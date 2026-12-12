/**
 * 結構強度：板、圓棒、圓管、方管、L 形角材、U 形支架在「靜止重量」下的彎曲應力、扭轉、挫屈與撓度。
 * 用 Euler–Bernoulli 樑理論，只算說得通的兩種情況：一端支撐（懸臂）與兩點支撐（簡支，可外伸）。
 * 其他情況（超靜定、整面貼合、太短太寬、異向性材料、自由外形）明確略過並寫出原因。
 *
 * 載重怎麼來：沿零件樹把每顆零件切開，切開後沒有碰地（或沒有鎖在世界上）的那一側就是「外側」，
 * 它的重量（力＋對接觸點的力矩）經由接觸面傳到這顆零件上。這和 checks.ts 的 holding() 是同一個假設：
 * 外側懸空、關節都撐住不動。
 */
import type { Finding } from './checks.ts';
import { G } from './compile.ts';
import { boundsOf, massOf, rootOf, subtree, type Doc, type Placed, type ResolvedMap } from './doc.ts';
import { apply, combine, cross, inv, mul, rotate, type MassProps, type Vec3 } from './math.ts';
import { on, type Param } from './param.ts';
import { corners } from './shapes.ts';

const { b, c, d } = on('2026-12-11');

// ── 材料強度 ─────────────────────────────────────────────
export interface MatStrength { E: Param; yield: Param; /** 沒有降伏、直接斷；降伏強度欄位放的是拉伸強度 */ brittle?: boolean }
export type MatEntry = MatStrength | { skip: string };
const TOOLBOX_POLY = 'https://www.engineeringtoolbox.com/polymer-properties-d_1222.html';
const PRUSA = 'Prusament PLA 技術資料表 v1.1（2022-07-27），列印試片 ISO 527-1（https://www.matterhackers.com/r/xFvGl8）';

/** 鍵和 materials.ts 的 MATERIALS 一樣。密度、摩擦在 materials.ts，這裡只放強度 */
export const STRENGTH: Record<string, MatEntry> = {
  al: {
    E: c('彈性模數', 68.9e9, 'Pa', '第三方資料庫：ASM Aerospace Specification Metals，6061-T6 典型值（拉、壓平均）https://asm.matweb.com/search/SpecificMaterial.asp?bassnum=MA6061T6', { tol: { rel: 0.03 } }),
    yield: c('降伏強度', 240e6, 'Pa', '6061-T6 規範最低值 240 MPa（35 ksi），引自 https://en.wikipedia.org/wiki/6061_aluminium_alloy；典型值約 276 MPa', { note: '材料只寫 6061，假設是 T6 回火；其他回火狀態低很多', critical: true }),
  },
  steel: {
    E: c('彈性模數', 210e9, 'Pa', 'EN 1993-1-1 §3.2.6 設計值 210 000 N/mm²（https://steelconstruction.info/images/2/2a/GN-3-01.pdf）'),
    yield: c('降伏強度', 235e6, 'Pa', 'EN 1993-1-1 表 3.1，S235、厚度 ≤ 40 mm（https://cdn.eurocodeapplied.com/design/en1993/steel-design-properties）', { note: '材料只寫「鋼」，假設最常見的結構鋼 S235；不鏽鋼、高強度鋼請在零件上覆寫', critical: true }),
  },
  brass: {
    E: c('彈性模數', 97e9, 'Pa', 'C36000 易削黃銅 14 100 ksi（https://www.ezlok.com/brass-properties）'),
    yield: c('降伏強度', 124e6, 'Pa', 'C36000 依回火 124–310 MPa，取下限（https://www.smithmetal.com/pdf/brass/c36000.pdf）', { note: '黃銅牌號、回火沒指定，用最低值', critical: true }),
  },
  pla: {
    E: b('彈性模數', 2.3e9, 'Pa', PRUSA + '，水平方向 2.3 ± 0.1 GPa', { tol: { rel: 0.05 } }),
    yield: b('降伏強度', 51e6, 'Pa', PRUSA + '，水平方向 51 ± 3 MPa（垂直 59 MPa，取低的）', { note: '實心列印件；列印參數、層向會讓強度差很多', critical: true }),
  },
  abs: {
    E: d('彈性模數', 2.0e9, 'Pa', { tol: { rel: 0.2 } }),
    yield: c('拉伸強度', 34e6, 'Pa', 'ABS 拉伸強度 5000–7500 psi 取下限（https://gulflink.health.mil/al_muth/al_muth_refs/n58en058/material.htm）', { critical: true }),
  },
  nylon: {
    E: c('彈性模數', 2.4e9, 'Pa', TOOLBOX_POLY + '（表上只寫 Nylon，未分 6 或 66）', { tol: { rel: 0.3 } }),
    yield: d('降伏強度', 40e6, 'Pa', { note: '尼龍吸水後強度明顯下降，暫取保守值', critical: true }),
  },
  acrylic: {
    E: c('彈性模數', 3.0e9, 'Pa', TOOLBOX_POLY + '（methacrylate）'),
    yield: c('拉伸強度', 74e6, 'Pa', TOOLBOX_POLY + '（methacrylate）', { note: '壓克力是脆性材料，沒有降伏，到這個值附近直接裂開；鑽孔、切邊的缺口會再降低', critical: true }),
    brittle: true,
  },
  plywood: { skip: '木材是異向性材料，順紋和橫紋的強度差好幾倍，合板還看層數；要用木材設計規範算' },
  carbon: { skip: '碳纖維是疊層複合材料，強度看纖維方向和疊層，不能當均質材料算' },
  rubber: { skip: '橡膠不是結構材料，變形太大，樑理論不適用' },
};

/** 門檻：都是工程判斷，不是材料數據 */
export const LIMITS = {
  warn: d('強度安全係數警告門檻', 2, '', { note: '只算靜止重量；動作時的加速度、衝擊、疲勞、螺絲孔應力集中都沒算，所以至少留 2 倍' }),
  sag: d('撓度警告門檻', 0.02, '跨距比例', { note: '下垂超過跨距 2% 一般肉眼看得出來，也會影響定位' }),
};
/** 跨距至少要斷面最大尺寸的幾倍才用樑理論；再短就是板或塊體，載重會往兩個方向散開 */
export const MIN_SLENDER = 2;
/** 跨距小於受彎方向斷面高度的這個倍數時，剪切變形不能忽略，撓度會低估 */
const SHORT = 5;
/** 兩個零件距離在這之內算碰在一起 */
const TOUCH = 0.001;

// ── 斷面 ───────────────────────────────────────────────
type Axis = 0 | 1 | 2;
/**
 * 樑座標 (u, s1, s2)：u 沿樑軸 = 零件座標第 axis 軸，s1、s2 依序是下兩軸（循環排列，仍是右手座標）
 * 斷面性質都以形心為準：I11 = ∫s1² dA、I22 = ∫s2² dA、I12 = ∫s1·s2 dA
 */
export interface Section {
  name: string;
  axis: Axis;
  A: number; I11: number; I22: number; I12: number;
  /** 形心在 (s1, s2) */
  c: [number, number];
  /** 算正向應力的外緣點，相對形心；圓形斷面用 circle */
  pts: [number, number][];
  circle?: number;
  /** 扭矩 → 最大剪應力 */
  tau(T: number): number;
  /** 斷面最大尺寸 */
  size: number;
  /** 斷面在 s1、s2 方向的高度 */
  dims: [number, number];
  /** 沿樑軸的範圍 */
  ext: [number, number];
}
interface Rect { s1: [number, number]; s2: [number, number] }
function rects(name: string, axis: Axis, list: Rect[], ext: [number, number], tau: Section['tau'] | 'open'): Section {
  let A = 0, m1 = 0, m2 = 0, i11 = 0, i22 = 0, i12 = 0;
  for (const r of list) {
    const w = r.s1[1] - r.s1[0], h = r.s2[1] - r.s2[0], a = w * h, x = (r.s1[0] + r.s1[1]) / 2, y = (r.s2[0] + r.s2[1]) / 2;
    A += a; m1 += a * x; m2 += a * y; i11 += (w ** 3 * h) / 12 + a * x * x; i22 += (w * h ** 3) / 12 + a * y * y; i12 += a * x * y;
  }
  const c1 = m1 / A, c2 = m2 / A;
  const pts = list.flatMap((r) => [[r.s1[0], r.s2[0]], [r.s1[0], r.s2[1]], [r.s1[1], r.s2[0]], [r.s1[1], r.s2[1]]].map(([x, y]): [number, number] => [x - c1, y - c2]));
  const lo1 = Math.min(...list.map((r) => r.s1[0])), hi1 = Math.max(...list.map((r) => r.s1[1])), lo2 = Math.min(...list.map((r) => r.s2[0])), hi2 = Math.max(...list.map((r) => r.s2[1]));
  // 開口薄壁斷面（角材、U 形）：J = Σ b·t³/3，τ = T·t / J（Roark 7th ed. 表 10.7 開口薄壁）
  const open = () => {
    const parts = list.map((r) => { const w = r.s1[1] - r.s1[0], h = r.s2[1] - r.s2[0]; return [Math.max(w, h), Math.min(w, h)]; });
    const J = parts.reduce((s, [l, t]) => s + (l * t ** 3) / 3, 0), t = Math.max(...parts.map((p) => p[1]));
    return (T: number) => (Math.abs(T) * t) / J;
  };
  return { name, axis, A, I11: i11 - A * c1 * c1, I22: i22 - A * c2 * c2, I12: i12 - A * c1 * c2, c: [c1, c2], pts, tau: tau === 'open' ? open() : tau, size: Math.max(hi1 - lo1, hi2 - lo2), dims: [hi1 - lo1, hi2 - lo2], ext };
}
/** 實心矩形扭轉（Roark 7th ed. 表 10.7 第 4 項，斷面 2a × 2b、a ≥ b） */
export function rectTorsion(w: number, h: number) {
  const a = Math.max(w, h) / 2, bb = Math.min(w, h) / 2, k = bb / a;
  return (T: number) => ((3 * Math.abs(T)) / (8 * a * bb * bb)) * (1 + 0.6095 * k + 0.8865 * k ** 2 - 1.8023 * k ** 3 + 0.91 * k ** 4);
}
const perm = (v: Vec3, a: Axis): Vec3 => [v[a], v[(a + 1) % 3], v[(a + 2) % 3]];

/** 零件型號 → 斷面；plate 的軸向要看支撐和載重，由呼叫端給 */
export function sectionOf(type: string, p: Record<string, number>, plateAxis: Axis = 0): Section | string {
  switch (type) {
    case 'plate': {
      const dims = [p.x, p.y, p.z], a = plateAxis, w = dims[(a + 1) % 3], h = dims[(a + 2) % 3];
      return rects(`${(w * 1000).toFixed(1)} × ${(h * 1000).toFixed(1)} mm 實心矩形`, a, [{ s1: [-w / 2, w / 2], s2: [-h / 2, h / 2] }], [-dims[a] / 2, dims[a] / 2], rectTorsion(w, h));
    }
    case 'rod': case 'tube': {
      const r = p.r, ri = type === 'tube' ? Math.max(0, p.r - p.t) : 0, I = (Math.PI * (r ** 4 - ri ** 4)) / 4, J = 2 * I;
      return { name: ri ? `外徑 ${(2 * r * 1000).toFixed(1)} mm、壁厚 ${((r - ri) * 1000).toFixed(1)} mm 圓管` : `直徑 ${(2 * r * 1000).toFixed(1)} mm 實心圓棒`, axis: 2, A: Math.PI * (r * r - ri * ri), I11: I, I22: I, I12: 0, c: [0, 0], pts: [], circle: r, tau: (T) => (Math.abs(T) * r) / J, size: 2 * r, dims: [2 * r, 2 * r], ext: [-p.h / 2, p.h / 2] };
    }
    case 'boxTube': {
      const t = Math.min(p.t, p.x / 2 - 1e-5, p.y / 2 - 1e-5), x = p.x, y = p.y;
      // 和 parts/structure.ts 的外形一樣拆成四片；扭轉用 Bredt 薄壁閉口公式 τ = T / (2·Am·t)
      const s = rects(`${(x * 1000).toFixed(0)} × ${(y * 1000).toFixed(0)} × ${(t * 1000).toFixed(1)} mm 方管`, 2, [1, -1].flatMap((k): Rect[] => [
        { s1: [k * (x - t) / 2 - t / 2, k * (x - t) / 2 + t / 2], s2: [-y / 2, y / 2] },
        { s1: [-(x - 2 * t) / 2, (x - 2 * t) / 2], s2: [k * (y - t) / 2 - t / 2, k * (y - t) / 2 + t / 2] },
      ]), [-p.h / 2, p.h / 2], (T) => Math.abs(T) / (2 * (x - t) * (y - t) * t));
      return { ...s, pts: [[-x / 2, -y / 2], [-x / 2, y / 2], [x / 2, -y / 2], [x / 2, y / 2]] };
    }
    case 'angle': {
      // 軸向 = 零件 y（寬 w）；s1 = 零件 z、s2 = 零件 x
      const t = p.t;
      return rects(`${(p.x * 1000).toFixed(0)} × ${(p.z * 1000).toFixed(0)} × ${(t * 1000).toFixed(1)} mm L 形角材`, 1, [
        { s1: [-t, 0], s2: [-p.x / 2, p.x / 2] },
        { s1: [-p.z, -t], s2: [p.x / 2 - t, p.x / 2] },
      ], [-p.w / 2, p.w / 2], 'open');
    }
    case 'channel': {
      // 軸向 = 零件 x（耳片寬）；s1 = 零件 y、s2 = 零件 z
      const t = p.t, o = p.y / 2 + t;
      return rects(`${(p.y * 1000).toFixed(0)} mm 內寬 U 形支架`, 0, [
        { s1: [-o, o], s2: [0, t] },
        { s1: [p.y / 2, o], s2: [t, p.z] },
        { s1: [-o, -p.y / 2], s2: [t, p.z] },
      ], [-p.x / 2, p.x / 2], 'open');
    }
    case 'poly': return '自由外形板的斷面沿長度會變，樑理論要等斷面；要用有限元素';
    case 'ball': return '球、膠囊不是細長件，樑理論不適用';
    case 'stl': return '匯入的 STL 沒有斷面資料，要用有限元素';
  }
  return '不是結構件';
}
/** 有算的零件型號 */
export const BEAM_TYPES = ['plate', 'rod', 'tube', 'boxTube', 'angle', 'channel', 'poly', 'ball', 'stl'];

// ── 樑的靜力 ─────────────────────────────────────────────
/** 沿樑軸 [u0, u1] 均勻分布的力 F 與力偶 C（樑座標）；u0 = u1 是集中載重。at 是作用點（軸向取分布中心） */
export interface Load { u0: number; u1: number; F: Vec3; C: Vec3; at: Vec3 }
export interface BeamCase {
  sec: Section;
  E: number;
  loads: Load[];
  /** 懸臂：一段支撐面；簡支：兩個支點（軸向位置） */
  support: { kind: 'cantilever'; u: [number, number]; at: Vec3 } | { kind: 'simple'; u: [number, number] };
}
export interface BeamResult {
  /** 最大正向應力、扭轉剪應力、von Mises，Pa */
  sigma: number; tau: number; vm: number;
  /** 最大應力的軸向位置 */
  where: number;
  /** 最大撓度 m 與位置 */
  sag: number; sagAt: number;
  /** 最大軸向壓力 N（≥ 0），Euler 挫屈臨界力 */
  compress: number; critical: number;
  span: number;
}
const N_STATIONS = 1600;
const addv = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const subv = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const sc = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const withU = (p: Vec3, u: number): Vec3 => [u, p[1], p[2]];

/** 樑的內力、應力、撓度。載重和支撐都用樑座標 */
export function solveBeam(bc: BeamCase): BeamResult {
  const { sec, E } = bc, [e0, e1] = sec.ext, line = (u: number): Vec3 => [u, sec.c[0], sec.c[1]];
  const loads = [...bc.loads];
  // 支撐反力
  const tot = loads.reduce<{ F: Vec3; M: Vec3 }>((s, l) => ({ F: addv(s.F, l.F), M: addv(s.M, addv(cross(subv(withU(l.at, (l.u0 + l.u1) / 2), line(0)), l.F), l.C)) }), { F: [0, 0, 0], M: [0, 0, 0] });
  let span: number;
  if (bc.support.kind === 'cantilever') {
    const s = bc.support, o = withU(s.at, (s.u[0] + s.u[1]) / 2);
    // 對支撐中心取力矩：反力偶 = −(全部載重對支撐中心的力矩)
    const M = addv(tot.M, cross(subv(line(0), o), tot.F));
    loads.push({ u0: s.u[0], u1: s.u[1], F: sc(tot.F, -1), C: sc(M, -1), at: o });
    span = Math.max(e1 - s.u[1], s.u[0] - e0);
  } else {
    const [u1, u2] = bc.support.u, L = u2 - u1;
    const R21 = (-tot.M[2] + u1 * tot.F[1]) / L, R22 = (tot.M[1] + u1 * tot.F[2]) / L;
    const R1: Vec3 = [-tot.F[0] / 2, -tot.F[1] - R21, -tot.F[2] - R22], R2: Vec3 = [-tot.F[0] / 2, R21, R22];
    // 扭矩兩端各撐一半；軸向力兩端各一半（真實分配看鎖附，屬超靜定）
    const T: Vec3 = [-tot.M[0] / 2, 0, 0];
    loads.push({ u0: u1, u1: u1, F: R1, C: T, at: line(u1) }, { u0: u2, u1: u2, F: R2, C: T, at: line(u2) });
    span = L;
  }
  const det = sec.I11 * sec.I22 - sec.I12 * sec.I12;
  const us: number[] = [], k1: number[] = [], k2: number[] = [];
  const out: BeamResult = { sigma: 0, tau: 0, vm: 0, where: e0, sag: 0, sagAt: e0, compress: 0, critical: Infinity, span };
  for (let i = 0; i <= N_STATIONS; i++) {
    const u = e0 + ((e1 - e0) * i) / N_STATIONS, p = line(u);
    // 左邊那一段的載重對切面形心的力與力矩
    let F: Vec3 = [0, 0, 0], M: Vec3 = [0, 0, 0];
    for (const l of loads) {
      const f = l.u1 - l.u0 > 1e-12 ? Math.min(1, Math.max(0, (u - l.u0) / (l.u1 - l.u0))) : u >= l.u0 - 1e-12 ? 1 : 0;
      if (!f) continue;
      const q = withU(l.at, l.u0 + (f * (l.u1 - l.u0)) / 2), Ff = sc(l.F, f);
      F = addv(F, Ff); M = addv(M, addv(cross(subv(q, p), Ff), sc(l.C, f)));
    }
    // 切面（外法向 +u）上的內力 = −左段載重
    const N = -F[0], M1 = -M[1], M2 = -M[2], T = M[0];
    // σ = N/A + a·s1 + b·s2，[I11 I12; I12 I22]·[a; b] = [−M2; M1]
    const a = (-M2 * sec.I22 - M1 * sec.I12) / det, bb = (M1 * sec.I11 + M2 * sec.I12) / det;
    const sigma = sec.circle ? Math.abs(N) / sec.A + sec.circle * Math.hypot(a, bb) : Math.max(...sec.pts.map(([x, y]) => Math.abs(N / sec.A + a * x + bb * y)));
    const tau = sec.tau(T), vm = Math.sqrt(sigma * sigma + 3 * tau * tau);
    if (vm > out.vm) Object.assign(out, { sigma, tau, vm, where: u });
    if (-N > out.compress) out.compress = -N;
    us.push(u); k1.push(a / E); k2.push(bb / E);
  }
  // 撓度：曲率積兩次，再加一次函數滿足支撐條件
  const integ = (y: number[]) => { const o = [0]; for (let i = 1; i < y.length; i++) o.push(o[i - 1] + ((y[i] + y[i - 1]) / 2) * (us[i] - us[i - 1])); return o; };
  const at = (y: number[], u: number) => { const t = Math.min(N_STATIONS, Math.max(0, ((u - e0) / (e1 - e0)) * N_STATIONS)), i = Math.min(N_STATIONS - 1, Math.floor(t)); return y[i] + (y[i + 1] - y[i]) * (t - i); };
  const w = [k1, k2].map((k) => {
    const th = integ(k), y = integ(th);
    let A0: number, A1: number;
    const s = bc.support;
    if (s.kind === 'cantilever' && s.u[1] - s.u[0] < 1e-9) { A1 = at(th, s.u[0]); A0 = at(y, s.u[0]) - A1 * s.u[0]; }
    else { const [p, q] = s.u, yp = at(y, p), yq = at(y, q); A1 = (yq - yp) / (q - p); A0 = yp - A1 * p; }
    return y.map((v, i) => v - A0 - A1 * us[i]);
  });
  us.forEach((u, i) => { const m = Math.hypot(w[0][i], w[1][i]); if (m > out.sag) { out.sag = m; out.sagAt = u; } });
  // Euler 挫屈：懸臂有效長度 2L、兩端支撐 1L；用最小主慣量
  const Imin = (sec.I11 + sec.I22) / 2 - Math.hypot((sec.I11 - sec.I22) / 2, sec.I12);
  out.critical = (Math.PI ** 2 * E * Imin) / ((bc.support.kind === 'cantilever' ? 2 : 1) * span) ** 2;
  return out;
}

// ── 從機器人文件找出每顆結構件的支撐與載重 ──────────────────────────
export type StrengthItem = { id: string; name: string } & (
  | { ok: false; why: string; /** 合併顯示用的短原因 */ short: string }
  | {
    ok: true; kind: 'cantilever' | 'simple'; section: string; material: string; yield: number; E: number; brittle: boolean;
    /** 用到的材料數值（含來源、等級） */ params: { E: Param; yield: Param };
    result: BeamResult; /** 拿來和強度比的等效應力：延性用 von Mises、脆性用最大主應力 */ eq: number;
    /** 強度安全係數 = 降伏（或拉伸）強度 / eq */ sf: number; /** 挫屈安全係數；沒有受壓是 Infinity */ buckle: number;
    /** 最大應力位置（世界座標） */ at: Vec3; notes: string[];
  }
);
type Box = { lo: Vec3; hi: Vec3 };
const boxOf = (pts: Vec3[]): Box => ({ lo: [0, 1, 2].map((i) => Math.min(...pts.map((p) => p[i]))) as unknown as Vec3, hi: [0, 1, 2].map((i) => Math.max(...pts.map((p) => p[i]))) as unknown as Vec3 });

export function strengthReport(doc: Doc, R: ResolvedMap, P: Map<string, Placed>): StrengthItem[] {
  const own = new Map<string, MassProps>();
  const props = (ids: Iterable<string>) => combine([...ids].map((id) => { if (!own.has(id)) own.set(id, massOf(doc, R, P, [id])); return own.get(id)!; }));
  const groups = new Map<string, { ids: Set<string>; anchors: Set<string> | string; low: number }>();
  const groupOf = (root: string) => {
    if (groups.has(root)) return groups.get(root)!;
    const ids = subtree(doc, root), fixed = !!doc.parts.find((p) => p.id === root)?.fixed, low = boundsOf(doc, R, P, ids).min[2];
    const grounded = low > -0.0005 && low < 0.002, anchors = new Set<string>(fixed ? [root] : []);
    if (grounded) for (const id of ids) { const r = R.get(id)!, p = P.get(id)!; if (r.shapes.some((s) => s.solid && corners(s, doc.meshes).some((v) => apply(mul(s.moving ? p.out : p.body, s), v)[2] < low + 0.0015))) anchors.add(id); }
    const g = { ids: new Set(ids), anchors: anchors.size ? anchors : '這一組沒有放在地面上、也沒有鎖在世界上，支撐位置不明', low: grounded ? low : -Infinity };
    groups.set(root, g);
    return g;
  };
  // 每顆零件的世界外框，用來找「碰在一起、但零件樹上沒接」的零件（它們也會分擔力）
  // 逐個外形（實心的）算世界外框，比整顆零件的外框準；先用整顆外框快速排除
  const boxes = new Map<string, { min: Vec3; max: Vec3 }>(), boxOfId = (id: string) => { if (!boxes.has(id)) boxes.set(id, boundsOf(doc, R, P, [id])); return boxes.get(id)!; };
  const shapeBoxes = new Map<string, Box[]>(), shapesOf = (id: string) => {
    if (!shapeBoxes.has(id)) { const r = R.get(id)!, pl = P.get(id)!; shapeBoxes.set(id, r.shapes.filter((x) => x.solid).map((x) => boxOf(corners(x, doc.meshes).map((v) => apply(mul(x.moving ? pl.out : pl.body, x), v))))); }
    return shapeBoxes.get(id)!;
  };
  const near3 = (x: { lo: ArrayLike<number>; hi: ArrayLike<number> }, y: { lo: ArrayLike<number>; hi: ArrayLike<number> }) => [0, 1, 2].every((i) => x.lo[i] <= y.hi[i] + TOUCH && y.lo[i] <= x.hi[i] + TOUCH);
  const touches = (a: string, b: string) => {
    const x = boxOfId(a), y = boxOfId(b);
    if (!near3({ lo: x.min, hi: x.max }, { lo: y.min, hi: y.max })) return false;
    const sa = shapesOf(a), sb = shapesOf(b);
    return sa.some((u) => sb.some((w) => near3(u, w)));
  };
  const out: StrengthItem[] = [];
  for (const p of doc.parts) {
    if (!BEAM_TYPES.includes(p.type)) continue;
    const r = R.get(p.id)!, base = { id: p.id, name: p.name };
    const skip = (why: string, short = why) => out.push({ ...base, ok: false, why, short });
    const matKey = p.material ?? r.type.material ?? '', mat = STRENGTH[matKey];
    const pre = sectionOf(p.type, r.d);
    if (typeof pre === 'string') { skip(pre); continue; }
    if (!mat) { skip('這種材料還沒有強度資料'); continue; }
    if ('skip' in mat) { skip(mat.skip); continue; }
    if ((r.d.fill ?? 1) < 1) { skip('填充率低於 100%：重量是等效的，內部結構不明，斷面性質不能用外形算'); continue; }
    const g = groupOf(rootOf(doc, p.id).id);
    if (typeof g.anchors === 'string') { skip(g.anchors); continue; }
    if (p.fixed) { skip('鎖在世界上，鎖附位置沒有定義'); continue; }
    /** 自己直接碰地：地面就是一個支撐，位置是碰地的那些點 */
    const ground = g.anchors.has(p.id);

    // 切開：父零件那一側＋每個子零件那一側
    const mine = new Set(subtree(doc, p.id));
    const branches: { via: string; ids: string[] }[] = [];
    if (p.parent) branches.push({ via: p.parent.part, ids: [...g.ids].filter((id) => !mine.has(id)) });
    for (const ch of doc.parts.filter((x) => x.parent?.part === p.id)) branches.push({ via: ch.id, ids: subtree(doc, ch.id) });
    const side = new Map<string, number>([[p.id, -1]]);
    branches.forEach((br, i) => br.ids.forEach((id) => side.set(id, i)));
    const ends = (l: Doc['links'][number]): string[] => l.kind === 'gear' ? [l.a, l.b] : l.kind === 'pin' || l.kind === 'spring' ? [l.a.part, l.b.part] : [];
    const loop = doc.links.map(ends).find((e) => e.length && (e.some((id) => !side.has(id)) ? e.some((id) => side.has(id)) : side.get(e[0]) !== side.get(e[1])));
    if (loop) { skip(loop.some((id) => !side.has(id)) ? '和另一組零件有連桿、彈簧或齒輪相連，力的路徑不只一條' : '有封閉連桿、彈簧或齒輪把兩側接起來，力的路徑不只一條（超靜定）'); continue; }
    const anchored = branches.filter((br) => br.ids.some((id) => (g.anchors as Set<string>).has(id)));
    if (anchored.length > 2) { skip(`有 ${anchored.length} 處支撐（超靜定），樑理論算不出各處分擔多少，要用有限元素`, '三處以上支撐（超靜定），樑理論算不出各處分擔多少，要用有限元素'); continue; }
    if (ground && anchored.length) { skip('自己碰地，另一側也有支撐（經由地面形成迴路），各撐多少算不出來', '自己碰地、另一側也有支撐，經由地面形成迴路（超靜定）'); continue; }
    if (!anchored.length && !ground) { skip('找不到支撐'); continue; }
    // 力的路徑不只零件樹這一條：自己碰到樹上沒接的零件（例如四根支柱撐同一片板，只有一根在樹上），
    // 或載重那一側另外靠在別的零件上（板子同時壓在其他支柱上、橫樑兩端都靠在縱樑上）。各分多少是超靜定，樑理論算不出來
    const treeNear = new Set([p.id, ...branches.map((br) => br.via)]);
    const side1 = [...g.ids].find((id) => !treeNear.has(id) && touches(p.id, id));
    const loadSides = branches.filter((br) => !anchored.includes(br));
    const side2 = side1 ? null : loadSides.map((br) => { const inside = new Set(br.ids); for (const id of br.ids) for (const o of g.ids) if (!inside.has(o) && o !== p.id && touches(id, o)) return { id, o }; return null; }).find(Boolean);
    if (side1 || side2) {
      const msg = side1 ? `還碰到「${R.get(side1)!.part.name}」，它在零件樹上沒和這顆接在一起，實際會分擔力` : `撐著的「${R.get(side2!.id)!.part.name}」另外也靠在「${R.get(side2!.o)!.part.name}」上，力會分給好幾條路`;
      skip(`${msg}；各分多少是超靜定，樑理論算不出來，要用有限元素`, '和別的零件一起分擔同一份力（多點支撐、超靜定），樑理論算不出各分多少；要用有限元素');
      continue;
    }

    // 接觸區（零件座標）：兩個零件外形外框的交集；只差 TOUCH 以內的面當作貼合面
    const body = P.get(p.id)!.body, toLocal = inv(body);
    const mineBoxes = r.shapes.filter((s) => s.solid).map((s) => boxOf(corners(s, doc.meshes).map((v) => apply(s, v))));
    const contact = (other: string): Box | null => {
      const ro = R.get(other)!, po = P.get(other)!;
      let lo: number[] | null = null, hi: number[] | null = null;
      for (const s of ro.shapes) {
        if (!s.solid) continue;
        const ob = boxOf(corners(s, doc.meshes).map((v) => apply(toLocal, apply(mul(s.moving ? po.out : po.body, s), v))));
        for (const mb of mineBoxes) {
          const l = [0, 1, 2].map((i) => Math.max(mb.lo[i], ob.lo[i])), h = [0, 1, 2].map((i) => Math.min(mb.hi[i], ob.hi[i]));
          if (l.some((x, i) => x - h[i] > TOUCH)) continue;
          for (let i = 0; i < 3; i++) if (l[i] > h[i]) l[i] = h[i] = (l[i] + h[i]) / 2;
          lo = lo ? lo.map((x, i) => Math.min(x, l[i])) : l; hi = hi ? hi.map((x, i) => Math.max(x, h[i])) : h;
        }
      }
      return lo && hi ? { lo: lo as unknown as Vec3, hi: hi as unknown as Vec3 } : null;
    };
    const touch = branches.map((br) => ({ br, box: contact(br.via) }));
    const lost = touch.find((t) => !t.box);
    if (lost) { skip(`和「${R.get(lost.br.via)!.part.name}」接在一起，外形卻沒有碰到，不知道力從哪裡傳過來`, '接在一起的零件外形沒有碰到，不知道力從哪裡傳過來'); continue; }
    const low = (pt: Vec3) => apply(body, pt)[2] < g.low + 0.0015, groundBox = ground ? boxOf(r.shapes.filter((s) => s.solid).flatMap((s) => corners(s, doc.meshes).map((v) => apply(s, v)).filter(low))) : null;
    const sup = groundBox ? [groundBox] : touch.filter((t) => anchored.includes(t.br)).map((t) => t.box!), center = (bx: Box) => [0, 1, 2].map((i) => (bx.lo[i] + bx.hi[i]) / 2) as unknown as Vec3;

    // 樑軸：板取支撐條件下跨距最長的方向；其他型號固定
    const spanOf = (sec: Section) => {
      const a = sec.axis, [e0, e1] = sec.ext;
      if (sup.length === 1) return Math.max(e1 - sup[0].hi[a], sup[0].lo[a] - e0);
      return Math.abs(center(sup[0])[a] - center(sup[1])[a]);
    };
    let sec = pre;
    if (p.type === 'plate') sec = ([0, 1, 2] as Axis[]).map((a) => sectionOf('plate', r.d, a) as Section).reduce((x, y) => (spanOf(y) / y.size > spanOf(x) / x.size + 1e-9 ? y : x));
    const a = sec.axis, span = spanOf(sec), mids = [...touch.map((t) => t.box!), ...(groundBox ? [groundBox] : [])].map((bx) => center(bx)[a]);
    // 支撐和載重都擠在同一段（例如 U 形支架兩耳夾輸出盤、底片接下一顆馬達）：力是橫著穿過斷面傳的
    if (mids.length > 1 && Math.max(...mids) - Math.min(...mids) < sec.size && span < MIN_SLENDER * sec.size) {
      if (p.type === 'angle' || p.type === 'channel') skip('支撐和載重在同一段斷面上，力是橫著穿過斷面傳（像框架或支架），不是沿樑軸彎曲；要用有限元素', '支撐和載重在同一段斷面上，力橫著穿過斷面（框架、支架），不是沿樑軸彎曲；要用有限元素');
      else skip('載重直接壓在支撐那一段上，力穿過厚度傳下去，沒有懸空的跨距可以彎', '載重直接壓在支撐那一段上，沒有懸空的跨距可以彎');
      continue;
    }
    if (sup.length === 1 && span < 1e-6) { skip('整段都被支撐住，沒有懸空的長度'); continue; }
    if (sup.length === 2 && sup.some((s) => s.hi[a] - s.lo[a] > span / 2)) { skip('支撐面很長，比較像整面貼合，不是兩點簡支'); continue; }
    if (span < MIN_SLENDER * sec.size) { skip(`懸空長度 ${(span * 1000).toFixed(0)} mm 只有斷面寬 ${(sec.size * 1000).toFixed(0)} mm 的 ${(span / sec.size).toFixed(1)} 倍；要 ${MIN_SLENDER} 倍以上才是樑，再短載重會往兩個方向散開，要用板理論或有限元素`, `懸空長度不到斷面寬的 ${MIN_SLENDER} 倍，是板或塊體不是樑，載重會往兩個方向散開；要用板理論或有限元素`); continue; }

    // 載重：沒支撐的每一側（重量經接觸面中心傳進來，加上重心偏移造成的力偶）＋自己的重量
    const toBeam = (v: Vec3) => perm(v, a), down = (m: number): Vec3 => toBeam(rotate(toLocal.rot, [0, 0, -G * m]));
    const loads: Load[] = [];
    for (const t of touch) {
      if (anchored.includes(t.br)) continue;
      const m = props(t.br.ids);
      if (!(m.mass > 0)) continue;
      const cpt = toBeam(center(t.box!)), F = down(m.mass), com = toBeam(apply(toLocal, m.com));
      loads.push({ u0: t.box!.lo[a], u1: t.box!.hi[a], F, C: cross(subv(com, cpt), F), at: cpt });
    }
    const self = props([p.id]);
    if (self.mass > 0) loads.push({ u0: sec.ext[0], u1: sec.ext[1], F: down(self.mass), C: [0, 0, 0], at: toBeam(apply(toLocal, self.com)) });
    const support: BeamCase['support'] = sup.length === 1
      ? { kind: 'cantilever', u: [sup[0].lo[a], sup[0].hi[a]], at: toBeam(center(sup[0])) }
      : { kind: 'simple', u: [center(sup[0])[a], center(sup[1])[a]].sort((x, y) => x - y) as [number, number] };
    // 零件上可以覆寫 E、yield（例如不鏽鋼、7075 鋁），沒覆寫就用材料表
    const ownParam = (k: 'E' | 'yield'): Param => { const o = p.over?.[k]; return o ? { ...mat[k], ...o, note: undefined } : mat[k]; };
    const Ep = ownParam('E'), Yp = ownParam('yield'), E = Ep.value, res = solveBeam({ sec, E, loads, support });
    // 延性材料用 von Mises；脆性材料用最大主應力（Rankine）
    const eq = mat.brittle ? res.sigma / 2 + Math.hypot(res.sigma / 2, res.tau) : res.vm;
    const notes: string[] = [];
    // 剪切變形看受彎方向的斷面高度
    const sumF = loads.reduce((s, l) => addv(s, l.F), [0, 0, 0] as Vec3), depth = Math.abs(sumF[1]) >= Math.abs(sumF[2]) ? sec.dims[0] : sec.dims[1];
    if (span < SHORT * depth) notes.push(`短樑（長度只有受彎方向斷面高度的 ${(span / depth).toFixed(1)} 倍），剪切變形沒算，撓度偏小`);
    if (p.type === 'angle' || p.type === 'channel') notes.push('開口斷面：載重沒有通過剪力中心時還會扭轉，扭轉以形心估算；折角處的應力集中沒算');
    if (p.type === 'tube' || p.type === 'boxTube') notes.push('薄壁的局部挫屈、壓扁沒算');
    if (support.kind === 'simple') notes.push('兩端當作不抗彎的支點；實際鎖死的話中段應力會小一些、端部大一些');
    if (mat.brittle) notes.push('脆性材料：到強度值附近直接裂開，不會先變形');
    // 樹上沒接、只是碰在一起的零件實際會分擔，這裡沒算（結果偏保守）
    const near = new Set([p.id, ...branches.map((br) => br.via)]), extra = [...g.ids].filter((id) => !near.has(id) && contact(id));
    if (extra.length) notes.push(`還碰到${extra.map((id) => `「${R.get(id)!.part.name}」`).join('')}，它們不在零件樹上相連；實際的力會分給它們或從它們傳進來，這裡只照零件樹的接法算，結果可能偏大也可能偏小`);
    if (support.kind === 'simple' && Math.abs(sumF[0]) > 0.1 * Math.hypot(sumF[1], sumF[2])) notes.push('有沿樑軸的分力，兩端各算一半；實際分配看鎖附');
    const back = (u: number): Vec3 => { const v: number[] = [0, 0, 0]; v[a] = u; v[(a + 1) % 3] = sec.c[0]; v[(a + 2) % 3] = sec.c[1]; return apply(body, v as unknown as Vec3); };
    out.push({
      ...base, ok: true, kind: support.kind, section: sec.name, material: matKey, yield: Yp.value, E, brittle: !!mat.brittle, params: { E: Ep, yield: Yp },
      result: res, eq, sf: Yp.value / Math.max(eq, 1e-12), buckle: res.compress > 0 ? res.critical / res.compress : Infinity, at: back(res.where), notes,
    });
  }
  return out;
}

/** 設計檢查用：超過門檻的強度、撓度問題，以及略過了哪些零件（依原因合併） */
export function strength(doc: Doc, R: ResolvedMap, P: Map<string, Placed>): Finding[] {
  const out: Finding[] = [], n = (v: number, k = 1) => v.toFixed(k), MPa = (v: number) => n(v / 1e6);
  const skipped = new Map<string, { why: string; parts: string[] }>();
  for (const it of strengthReport(doc, R, P)) {
    if (!it.ok) { const k = skipped.get(it.short) ?? { why: it.why, parts: [] }; k.parts.push(it.id); skipped.set(it.short, k); continue; }
    const r = it.result, how = `${it.kind === 'cantilever' ? '懸臂' : '兩點支撐、跨距'} ${n(r.span * 1000, 0)} mm，${it.section}`;
    const what = it.brittle ? '拉伸強度' : '降伏強度', sf = Math.min(it.sf, it.buckle), buckled = it.buckle < it.sf;
    const why = buckled ? `受壓 ${n(r.compress, 1)} N，挫屈臨界 ${n(r.critical, 1)} N` : `最大應力 ${MPa(it.eq)} MPa，${what} ${MPa(it.yield)} MPa`;
    if (sf < 1) out.push({ level: 'bad', text: `「${it.name}」放著不動就會${buckled ? '挫屈' : it.brittle ? '裂開' : '永久變形'}：${why}（安全係數 ${n(sf, 2)}，${how}）`, parts: [it.id] });
    else if (sf < LIMITS.warn.value) out.push({ level: 'warn', text: `「${it.name}」強度餘裕不夠：${why}，安全係數 ${n(sf, 2)}，低於 ${LIMITS.warn.value}；動起來的衝擊還沒算（${how}）`, parts: [it.id] });
    if (r.sag > LIMITS.sag.value * r.span) out.push({ level: 'warn', text: `「${it.name}」下垂 ${n(r.sag * 1000, 2)} mm，是跨距的 ${n((r.sag / r.span) * 100)}%（${how}）`, parts: [it.id] });
  }
  for (const [short, { why, parts }] of skipped) out.push({ level: 'info', text: parts.length > 1 ? `強度沒有算這 ${parts.length} 件：${short}` : `「${R.get(parts[0])?.part.name ?? parts[0]}」強度沒有算：${why}`, parts });
  const rank = { bad: 0, warn: 1, info: 2 };
  return out.sort((x, y) => rank[x.level] - rank[y.level]);
}
