/**
 * 設計判讀：把總重、重心、底寬、傾倒角、每顆馬達的出力餘裕、電池續航
 * 轉成「好、要注意、要改」和具體建議。只用靜止姿勢算得出來的事；
 * 動作中的受力、耗電看測試結果。每個門檻都在 LIMITS，附來源與等級。
 */
import { holding, type Finding } from './checks.ts';
import { analyze } from './circuit.ts';
import { G } from './compile.ts';
import { boundsOf, childrenOf, massOf, subtree, type Doc, type Placed, type ResolvedMap } from './doc.ts';
import { apply, cross, dot, mul, rotate, sub, unit, type Vec3 } from './math.ts';
import { on, type Param } from './param.ts';
import { corners } from './shapes.ts';

export type Verdict = 'good' | 'watch' | 'bad';
export type InsightKind = 'mass' | 'tip' | 'climb' | 'actuator' | 'battery' | 'check';
export interface Insight {
  title: string;
  verdict: Verdict;
  /** 為什麼這樣判斷（白話，含數字） */
  why: string;
  /** 怎麼改；不用改時說明可以怎麼更好 */
  fix: string;
  /** 判斷依據：公式、門檻與來源 */
  basis: string;
  parts: string[];
  /** 畫面可以移過去看的位置（世界座標） */
  at?: Vec3;
  kind: InsightKind;
}

const { c, d } = on('2026-12-11');
const DEG = Math.PI / 180;
/** 判讀門檻。等級 C 寫明推算方式，等級 D 是經驗值（假設） */
export const LIMITS = {
  ramp: c('輪椅坡道最大坡度', Math.atan(1 / 12), 'rad', '美國 2010 ADA 無障礙設計標準 405.2：坡道坡度不得大於 1:12；atan(1/12) ≈ 4.76°'),
  tipGood: d('建議傾倒角', 15 * DEG, 'rad', { note: '經驗值：起步、煞車、被輕碰時車身多出來的傾斜常在 10° 上下，再留一點' }),
  climbGood: d('建議爬坡能力倍數', 2, '', { note: '經驗值：能爬的坡至少是輪椅坡道的 2 倍，留力氣給加速和地面不平' }),
  reserve: d('馬達建議保留的力氣', 0.3, '', { note: '經驗值：撐住姿勢後至少再留 30%，給加速、被推和電壓下降用' }),
  runBad: d('續航太短', 10 * 60, 's', { note: '經驗值：少於 10 分鐘，展示或比賽一場都撐不完' }),
  runGood: d('續航足夠', 30 * 60, 's', { note: '經驗值：一般展示、比賽一場約 10–30 分鐘' }),
} satisfies Record<string, Param>;

// ── 公式（也給測試用）
/** 傾倒角：重心高 h、重心到支撐邊緣的水平距離 b（半底寬），傾斜超過 atan(b/h) 重心就跑出支撐範圍 */
export const tipAngle = (b: number, h: number) => Math.atan2(b, h);
/** 只靠輪子出力能爬的坡度：坡上分力 m·g·sinθ = 輪緣推力 ΣT/r */
export const climbAngle = (push: number, mass: number) => (mass > 0 ? Math.asin(Math.min(1, push / (mass * G))) : Math.PI / 2);
/** 剩下的力氣比例：1 − 需要 ÷ 可用 */
export const reserveOf = (need: number, limit: number) => (limit > 0 ? 1 - need / limit : -Infinity);
/** 續航（秒）：可用電量 Ah × 3600 ÷ 平均電流 A */
export const runtimeOf = (ah: number, amps: number) => (amps > 0 ? (ah * 3600) / amps : Infinity);

const worst = (v: Verdict[]): Verdict => (v.includes('bad') ? 'bad' : v.includes('watch') ? 'watch' : 'good');
const deg = (r: number) => `${(r / DEG).toFixed(1)}°`;
const mm = (m: number) => `${Math.round(m * 1000)} mm`;
const kgText = (m: number) => (m < 1 ? `${Math.round(m * 1000)} g` : `${+m.toFixed(m < 10 ? 2 : m < 100 ? 1 : 0)} kg`);
const kgcm = (t: number) => `${+(t / 0.0980665).toFixed(1)} kg·cm`;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const timeText = (s: number) => (!Number.isFinite(s) || s > 10 * 3600 ? '超過 10 小時' : s >= 3600 ? `約 ${+(s / 3600).toFixed(1)} 小時` : `約 ${Math.max(1, Math.round(s / 60))} 分鐘`);
const src = (p: Param) => `${p.grade === 'D' ? '假設' : p.grade === 'C' ? '推算' : '原廠'}：${p.label} ${p.unit === 'rad' ? deg(p.value) : p.unit === 's' ? `${p.value / 60} 分鐘` : p.unit === '' && p.value < 1 ? pct(p.value) : p.value}${p.grade === 'D' ? `（${p.note}）` : `（${p.source}）`}`;

/** 2D 凸包（逆時針） */
export function hull(p: [number, number][]): [number, number][] {
  p = [...p].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const x = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (q: [number, number][]) => { const h: [number, number][] = []; for (const v of q) { while (h.length > 1 && x(h[h.length - 2], h[h.length - 1], v) <= 1e-12) h.pop(); h.push(v); } h.pop(); return h; };
  return p.length < 3 ? p : [...half(p), ...half([...p].reverse())];
}
/** 往哪邊倒：邊緣的外法線取最大分量 */
const sideText = (n: [number, number]) => (Math.abs(n[0]) >= Math.abs(n[1]) ? (n[0] > 0 ? '前' : '後') : n[1] > 0 ? '左' : '右');

/** 著地的點，依零件分組（和 checks.ts 的 supportMargin 同一個 1.5 mm 判定） */
export function contactsOf(doc: Doc, R: ResolvedMap, P: Map<string, Placed>, ids: readonly string[]) {
  const low = boundsOf(doc, R, P, ids).min[2], by = new Map<string, [number, number][]>();
  for (const id of ids) {
    const r = R.get(id)!, p = P.get(id)!;
    for (const s of r.shapes) if (s.solid) for (const v of corners(s, doc.meshes)) { const w = apply(mul(s.moving ? p.out : p.body, s), v); if (w[2] < low + 0.0015) by.set(id, [...(by.get(id) ?? []), [w[0], w[1]]]); }
  }
  // 輪子是圓的，1.5 mm 的容許範圍會把它算成一小片；實際只有沿輪軸的一條線（滾珠只有一點）著地
  for (const [id, pts] of by) {
    const r = R.get(id)!;
    if (r.type.group !== '輪子') continue;
    const cx = pts.reduce((s, q) => s + q[0], 0) / pts.length, cy = pts.reduce((s, q) => s + q[1], 0) / pts.length, z = rotate(P.get(id)!.body.rot, [0, 0, 1]), l = Math.hypot(z[0], z[1]);
    const a = r.joint?.type === 'ball' || l < 1e-6 ? null : [z[0] / l, z[1] / l];
    by.set(id, a ? pts.map((q) => { const t = (q[0] - cx) * a[0] + (q[1] - cy) * a[1]; return [cx + t * a[0], cy + t * a[1]]; }) : [[cx, cy]]);
  }
  return { low, by };
}

export interface Support {
  low: number; com: Vec3; mass: number;
  /** 重心離最低點的高度 */
  h: number;
  /** 最弱那一邊：重心到支撐邊緣的距離（負的代表在外面）、外法線、傾倒角 */
  b: number; normal: [number, number]; angle: number;
  /** 支撐面前後、左右的長度 */
  size: [number, number];
  points: number;
}
/** 一組零件放在地上的穩定度 */
export function supportOf(doc: Doc, R: ResolvedMap, P: Map<string, Placed>, ids: readonly string[]): Support {
  const { low, by } = contactsOf(doc, R, P, ids), m = massOf(doc, R, P, ids), h = Math.max(1e-6, m.com[2] - low), poly = hull([...by.values()].flat());
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]), size: [number, number] = poly.length ? [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)] : [0, 0];
  let b = -Infinity, normal: [number, number] = [1, 0];
  if (poly.length >= 3) {
    b = Infinity;
    poly.forEach((a, i) => {
      const q = poly[(i + 1) % poly.length], l = Math.hypot(q[0] - a[0], q[1] - a[1]); if (l < 1e-9) return;
      const dist = ((q[0] - a[0]) * (m.com[1] - a[1]) - (q[1] - a[1]) * (m.com[0] - a[0])) / l;
      if (dist < b) { b = dist; normal = [(q[1] - a[1]) / l, -(q[0] - a[0]) / l]; }
    });
  }
  return { low, com: m.com, mass: m.mass, h, b, normal, angle: Number.isFinite(b) ? tipAngle(b, h) : -Math.PI / 2, size, points: poly.length };
}

/**
 * 地面怎麼分攤重量：各著地零件的接觸中心分到多少牛頓。
 * 1 處全部；2 處用槓桿；3 處以上取最小平方解（假設：剛體、地面不變形）。
 */
export function groundShare(centers: [number, number][], com: [number, number], weight: number): number[] {
  const n = centers.length;
  if (n === 0) return [];
  if (n === 1) return [weight];
  if (n === 2) {
    const [a, b] = centers, ab = [b[0] - a[0], b[1] - a[1]], l2 = ab[0] ** 2 + ab[1] ** 2;
    const t = l2 > 1e-12 ? Math.min(1, Math.max(0, ((com[0] - a[0]) * ab[0] + (com[1] - a[1]) * ab[1]) / l2)) : 0.5;
    return [weight * (1 - t), weight * t];
  }
  // A F = [W, W·x, W·y]，F = Aᵀ (A Aᵀ)⁻¹ b
  const A = [centers.map(() => 1), centers.map((p) => p[0]), centers.map((p) => p[1])], M = A.map((r) => A.map((q) => r.reduce((s, v, i) => s + v * q[i], 0)));
  const det = M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
  if (Math.abs(det) < 1e-18) return centers.map(() => weight / n);
  const inv = [0, 1, 2].map((i) => [0, 1, 2].map((j) => { const r = [0, 1, 2].filter((k) => k !== j), q = [0, 1, 2].filter((k) => k !== i); return ((i + j) % 2 ? -1 : 1) * (M[r[0]][q[0]] * M[r[1]][q[1]] - M[r[0]][q[1]] * M[r[1]][q[0]]) / det; }));
  const rhs = [weight, weight * com[0], weight * com[1]], y = inv.map((r) => r.reduce((s, v, i) => s + v * rhs[i], 0));
  const F = centers.map((_, k) => Math.max(0, y[0] + y[1] * A[1][k] + y[2] * A[2][k])), sum = F.reduce((s, v) => s + v, 0);
  return sum > 0 ? F.map((v) => (v * weight) / sum) : centers.map(() => weight / n);
}

interface Load { id: string; need: number; limit: number; stall: number; rated: boolean; grounded: boolean; current: number }
/** 每顆有動力的關節：撐住目前姿勢要多少扭力。腳踩地的用地面反力算，懸空的用 holding() */
export function actuatorLoads(doc: Doc, R: ResolvedMap, P: Map<string, Placed>, groups: string[][]): Load[] {
  const riders = new Map<string, Set<string>>(), riderOf = (id: string) => { let p = doc.parts.find((x) => x.id === id); while (p?.parent) { const up = p.parent; if (R.get(up.part)?.frames[up.frame]?.moving) return up.part; p = doc.parts.find((x) => x.id === up.part); } return null; };
  for (const p of doc.parts) { let j = riderOf(p.id); while (j) { if (!riders.has(j)) riders.set(j, new Set()); riders.get(j)!.add(p.id); j = riderOf(j); } }
  const ground = new Map<string, { centers: Map<string, Vec3>; share: Map<string, number> }>();
  for (const g of groups) {
    const root = doc.parts.find((p) => p.id === g[0])!;
    if (root.fixed) continue;
    const { low, by } = contactsOf(doc, R, P, g);
    if (low > 0.002 || !by.size) continue;
    const m = massOf(doc, R, P, g), ids = [...by.keys()], cs = ids.map((id) => { const pts = by.get(id)!; return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length] as [number, number]; });
    const F = groundShare(cs, [m.com[0], m.com[1]], m.mass * G), info = { centers: new Map(ids.map((id, i) => [id, [cs[i][0], cs[i][1], low] as Vec3])), share: new Map(ids.map((id, i) => [id, F[i]])) };
    for (const id of g) ground.set(id, info);
  }
  return holding(doc, R, P).map((h) => {
    const r = R.get(h.id)!, out = [...(riders.get(h.id) ?? [])], gi = ground.get(h.id), touching = gi ? out.filter((id) => gi.centers.has(id)) : [];
    let need = h.need;
    if (gi && touching.length) {
      const w = P.get(h.id)!.body, axis = unit(rotate(w.rot, r.joint!.axis)), j = apply(w, r.joint!.pos), mo = massOf(doc, R, P, out);
      let t = cross(sub(mo.com, j), [0, 0, -G * mo.mass]);
      for (const id of touching) { const f = cross(sub(gi.centers.get(id)!, j), [0, 0, gi.share.get(id)!]); t = [t[0] + f[0], t[1] + f[1], t[2] + f[2]]; }
      need = Math.abs(dot(axis, t));
    }
    const rated = h.rated > 0, limit = rated ? h.rated : h.stall / 2;
    const kt = r.s.torquePerAmp || 1, current = (r.s.idle ?? 0) + (r.type.device === 'dcmotor' ? r.s.noLoadCurrent ?? 0 : 0) + need / kt;
    return { id: h.id, need, limit, stall: h.stall, rated, grounded: touching.length > 0, current };
  });
}

/** 機器人本體的零件組：每個最上層零件一組，不含牆、木塊這類沒有關節也沒有電子零件的東西 */
function robotGroups(doc: Doc, R: ResolvedMap) {
  const all = childrenOf(doc, null).map((p) => subtree(doc, p.id)), real = all.filter((g) => g.some((id) => R.get(id)!.joint || R.get(id)!.type.device));
  return real.length ? real : all;
}

// ── 設計檢查：一句話 → 標題、怎麼改
const RULES: [RegExp, string, string][] = [
  [/地面以下/, '零件陷進地面', '按「放到地面」，或把這一組整個往上移。'],
  [/離地/, '一開始是懸空的', '按「放到地面」，讓它一開始就站在地上。'],
  [/STL/, 'STL 外形不完整', '換一個封閉的 STL 檔，或在規格裡直接填秤出來的重量。'],
  [/輪廓有問題/, '外形畫錯了', '拖動外形的點，讓邊線不要交叉、不要重疊。'],
  [/沒有重量/, '零件沒有重量', '填尺寸或在規格裡填重量。'],
  [/起始角度超出/, '起始角度超出範圍', '把關節位置拉回可動範圍內，或放寬這顆的最小、最大角度。'],
  [/沒有接油箱/, '引擎沒有油', '到「連接」加一個「供油」，把油箱接到引擎。'],
  [/只會空轉/, '引擎沒有接到東西', '到「連接」加「引擎傳動」，接上變速箱和輪子。'],
  [/軸不平行|碰不到|中心距|模數|節距|不能連動/, '齒輪或皮帶沒對好', '讓兩顆裝在平行的軸上、厚度方向對齊；中心距照提示的正確值調整，兩顆的模數（或節距）要一樣。'],
  [/傳動設定無效/, '傳動接錯了', '「引擎傳動」的輸出要選會轉的關節（例如輪轂的輪軸）。'],
  [/接合點差/, '連桿兩端沒對上', '把兩個接合點移到同一個位置，或刪掉這個連接。'],
  [/同時堵轉/, '電源可能供不起', '換能放更大電流的電池或降壓板，或在程式裡避免所有馬達同時出全力。'],
  [/連續 [\d.]+ A/, '驅動板太小', '換可以長時間通過更大電流的驅動板，或換一顆比較省電的馬達。'],
  [/安全係數|撓度|挫屈|降伏|裂/, '結構可能撐不住', '把零件加厚、換更硬的材料，或縮短懸空的長度、在中間多加一個支撐。'],
  [/^線 /, '電線太細或太長', '換粗一點的線（AWG 數字越小越粗），或把線縮短。'],
];
const COVERED = /撐不住|可長時間使用|重心超出支撐範圍|只有一點或一線著地/;
function fromFinding(f: Finding, P: Map<string, Placed>): Insight | null {
  if (COVERED.test(f.text) || (f.level === 'info' && !/離地|空轉/.test(f.text))) return null;
  const rule = RULES.find(([re]) => re.test(f.text)), pts = f.parts.map((id) => P.get(id)?.body.pos).filter((p): p is Vec3 => !!p);
  const at = pts.length ? ([0, 1, 2].map((i) => pts.reduce((s, p) => s + p[i], 0) / pts.length) as unknown as Vec3) : undefined;
  return {
    kind: 'check', title: rule?.[1] ?? '設計檢查', verdict: f.level === 'bad' ? 'bad' : 'watch', why: f.text, parts: f.parts, at,
    fix: rule?.[2] ?? '按「看零件」找到它，再檢查位置與規格。', basis: '設計檢查（checks.ts）用目前的姿勢與零件規格算出來的。',
  };
}

export function insight(doc: Doc, R: ResolvedMap, P: Map<string, Placed>, findings: readonly Finding[]): Insight[] {
  const out: Insight[] = [], name = (id: string) => R.get(id)?.part.name ?? id;
  if (!doc.parts.length) return out;
  const groups = robotGroups(doc, R), ids = groups.flat(), total = massOf(doc, R, P, ids);
  const loads = actuatorLoads(doc, R, P, groups), drive: Verdict[] = [];

  // ── 每顆馬達的力氣
  const reserve = LIMITS.reserve.value, judged = loads.map((l) => {
    const left = reserveOf(l.need, l.limit), v: Verdict = l.need >= l.stall ? 'bad' : left < reserve ? 'watch' : 'good';
    return { ...l, left, v };
  }).sort((a, b) => a.left - b.left);
  const motorItems: Insight[] = [];
  for (const l of judged.filter((x) => x.v !== 'good')) {
    const want = l.need / (1 - reserve), how = l.grounded ? '（腳踩在地上時，地面把身體的重量推回來，這顆關節要撐住上面的身體）' : '（關節外側的零件懸空、不動時）';
    motorItems.push({
      kind: 'actuator', verdict: l.v, parts: [l.id], at: P.get(l.id)?.body.pos,
      title: l.v === 'bad' ? `「${name(l.id)}」撐不住` : `「${name(l.id)}」力氣不太夠`,
      why: `撐住現在這個姿勢要 ${kgcm(l.need)}${how}；它${l.rated ? '可以長時間出' : '在不過熱的前提下大約能出'} ${kgcm(l.limit)}，被卡住時最多 ${kgcm(l.stall)}。${l.v === 'bad' ? '連最大力氣都不夠，會直接垂下去。' : l.left < 0 ? `超過可長時間出力的 ${pct(-l.left)}，撐久了會過熱。` : `只剩 ${pct(l.left)} 的力氣可以拿來動作。`}`,
      fix: `換一顆可以長時間出 ${kgcm(want)} 以上的型號；或讓它要撐的重量變輕、離轉軸近一點——扭力＝重量 × 離轉軸的水平距離，距離減半，需要的力氣也減半。`,
      basis: `需要的扭力＝各零件重量 × 到轉軸的水平距離${l.grounded ? '，加上地面反力 × 腳底到轉軸的距離（兩腳以上用槓桿或最小平方分攤，屬於假設）' : ''}。撐不住：大於堵轉扭力（原廠）。${l.rated ? '可長時間出力用原廠額定扭力' : '原廠沒有額定扭力，改用堵轉的一半（直流馬達功率最大的點，公式推得）'}。${src(LIMITS.reserve)}。`,
    });
  }
  drive.push(...judged.map((x) => x.v));
  const fine = judged.filter((x) => x.v === 'good');
  if (fine.length) motorItems.push({
    kind: 'actuator', verdict: 'good', parts: fine.map((x) => x.id),
    title: judged.length === fine.length ? `${fine.length} 顆馬達都撐得住` : `其餘 ${fine.length} 顆馬達撐得住`,
    why: `撐住現在的姿勢後還剩的力氣：${fine.slice(0, 10).map((x) => `${name(x.id)} ${pct(x.left)}`).join('、')}${fine.length > 10 ? `……共 ${fine.length} 顆` : ''}。`,
    fix: '不用改。動作很快或要抬東西時，力氣會比靜止時多用，最少的那顆要先看。',
    basis: `剩下的力氣＝1 − 需要扭力 ÷ 可長時間出的扭力；至少要留 ${pct(reserve)}（${src(LIMITS.reserve)}）。`,
  });

  // ── 爬坡（直流馬達帶輪子）
  const wheelR = (id: string) => { const r = R.get(id)!; return r.type.group === '輪子' ? r.s.radius ?? r.d.r ?? 0 : 0; };
  const drivers = loads.map((l) => ({ l, w: doc.parts.filter((p) => p.parent?.part === l.id).map((p) => wheelR(p.id)).find((x) => x > 0) })).filter((x) => R.get(x.l.id)!.type.device === 'dcmotor' && x.w);
  if (drivers.length) {
    const push = drivers.reduce((s, x) => s + x.l.limit / x.w!, 0), ang = climbAngle(push, total.mass), ramp = LIMITS.ramp.value, k = LIMITS.climbGood.value;
    const v: Verdict = ang < ramp ? 'bad' : ang < ramp * k ? 'watch' : 'good'; drive.push(v);
    out.push({
      kind: 'climb', verdict: v, parts: drivers.map((x) => x.l.id),
      title: ang >= Math.PI / 2 - 1e-9 ? '輪子推力很足' : `最陡能爬 ${deg(ang)} 的坡`,
      why: `${drivers.length} 顆輪子馬達長時間能推 ${(push / G).toFixed(1)} 公斤力，機器人 ${kgText(total.mass)}。${v === 'bad' ? '連輪椅坡道都上不去。' : v === 'watch' ? '能上輪椅坡道，但沒剩多少力氣加速。' : '輪椅坡道沒問題，還有力氣加速。'}（還沒算輪子會不會打滑。）`,
      fix: v === 'good' ? '不用改。' : `換減速比更大（轉比較慢、力氣比較大）的馬達、用小一點的輪子，或減輕重量；要爬 ${deg(ramp * k)} 需要推力 ${(Math.sin(ramp * k) * total.mass).toFixed(2)} 公斤力。`,
      basis: `坡度＝asin(輪緣推力 ÷ 重量)，輪緣推力＝Σ 馬達可長時間出的扭力 ÷ 輪半徑。輪椅坡道 ${deg(ramp)}（${LIMITS.ramp.source}）；${src(LIMITS.climbGood)}。`,
    });
  }

  // ── 總重
  const heavy = ids.map((id) => ({ id, m: massOf(doc, R, P, [id]).mass })).sort((a, b) => b.m - a.m).slice(0, 3), mv = worst(drive);
  const tight = judged[0];
  out.unshift({
    kind: 'mass', verdict: mv, parts: heavy.map((x) => x.id), at: total.com,
    title: `總重 ${kgText(total.mass)}`,
    why: `最重的是${heavy.map((x) => `「${name(x.id)}」${kgText(x.m)}（${pct(x.m / total.mass)}）`).join('、')}。${mv === 'good' ? (drive.length ? '要靠馬達撐住或推動的地方都夠力（見下面的項目）。' : '這台沒有靠馬達抬起或推動的重量要檢查，重量主要影響搬運、慣性和煞車距離。') : `這個重量讓${tight && tight.v !== 'good' ? `「${name(tight.id)}」` : '輪子馬達'}力氣不夠，見下面的項目。`}`,
    fix: mv === 'good' ? `想更輕可以先從「${name(heavy[0].id)}」下手。` : `先減最重的零件（例如換小一點的電池、把實心板改成鏤空或填充率低一點），或把重的東西往馬達的轉軸靠近、往下放。`,
    basis: '重量＝各零件體積 × 材料密度（或原廠重量）加總；好不好看馬達撐不撐得動，門檻見馬達和爬坡項目。',
  });

  // ── 會不會倒
  for (const g of groups) {
    const root = doc.parts.find((p) => p.id === g[0])!, s = supportOf(doc, R, P, g), imu = g.some((id) => R.get(id)!.type.device === 'imu'), good = LIMITS.tipGood.value, ramp = LIMITS.ramp.value;
    if (root.fixed && s.low > 0.002) continue;
    const at: Vec3 = [s.com[0], s.com[1], s.com[2]], side = sideText(s.normal), base = `重心高 ${mm(s.h)}，支撐面前後 ${mm(s.size[0])}、左右 ${mm(s.size[1])}。`;
    const basis = `傾倒角＝atan(b ÷ h)，h 是重心離地高度，b 是重心到最近支撐邊緣的水平距離（半底寬）。要改：${deg(ramp)} 以下（放在輪椅坡道上就倒，${LIMITS.ramp.source}）；${src(LIMITS.tipGood)}。`;
    const fixFor = () => { const bNeed = s.h * Math.tan(good), hNeed = s.b / Math.tan(good); return `支撐面往${side}邊加寬到重心離邊緣 ${mm(bNeed)}（現在 ${mm(Math.max(0, s.b))}）${s.b > 0 ? `，或把重心降到 ${mm(hNeed)} 以下（例如把電池往下放）` : ''}。`; };
    let v: Verdict, title: string, why: string, fix: string;
    if (s.points < 3) {
      v = imu ? 'watch' : 'bad'; title = '只靠一點或一條線著地';
      why = `${base}放著不動一定會倒${imu ? '；這台有慣性感測器，設計上是靠程式一直調整來站穩（像平衡車）' : '，而且沒有慣性感測器，程式也不知道自己在倒'}。`;
      fix = imu ? '確認程式有平衡控制；想放著也不倒，可以加一顆萬向滾珠輪當第三個支撐點。' : '加第三個支撐點（例如萬向滾珠輪），或加慣性感測器用程式平衡。';
    } else if (s.b < 0) {
      v = 'bad'; title = `放著會往${side}倒`;
      why = `${base}重心已經在支撐面外 ${mm(-s.b)}。`; fix = `把重的零件往${side === '前' ? '後' : side === '後' ? '前' : side === '左' ? '右' : '左'}移，或${fixFor()}`;
    } else {
      v = s.angle < ramp ? (imu ? 'watch' : 'bad') : s.angle < good ? 'watch' : 'good';
      title = `傾斜 ${deg(s.angle)} 就會倒`;
      why = `${base}最容易往${side}倒：重心離${side}邊緣 ${mm(s.b)}，所以往${side}傾斜超過 ${deg(s.angle)} 就翻過去。${v === 'good' ? '一般的晃動和小坡都沒問題。' : s.angle < ramp ? `放在輪椅坡道（${deg(ramp)}）上就會倒${imu ? '，要靠程式平衡' : ''}。` : `穩但不寬裕，急停或被碰一下可能倒${imu ? '；有慣性感測器，可以靠程式補救' : ''}。`}`;
      fix = v === 'good' ? '不用改。' : fixFor();
    }
    if (root.fixed) { why = `模擬裡「${root.name}」鎖在世界上，不會倒。實際做的時候要用螺絲或夾具鎖住；以下是沒鎖時的判讀：${why}`; v = v === 'bad' ? 'watch' : v; }
    out.push({ kind: 'tip', verdict: v, title, why, fix, basis, parts: g, at });
  }

  // ── 電池
  const cells = ids.filter((id) => R.get(id)!.type.device === 'battery');
  if (cells.length) {
    // 串聯的電池同一串只算最先用完的那顆（安時數不會相加）；不同串（並聯或各自供電）才相加；沒接線的各算一組
    const one = (id: string) => R.get(id)!.s.capacity * (R.get(id)!.s.usable ?? 1);
    const chains = new Map<string, string[]>();
    for (const f of Object.values(analyze(doc, R).circuit.feeds)) if (f.batteries.length) chains.set([...f.batteries].sort().join('|'), f.batteries);
    const counted = new Set<string>();
    let ah = 0;
    for (const ch of chains.values()) { const fresh = ch.filter((id) => !counted.has(id)); if (!fresh.length) continue; ah += Math.min(...ch.map(one)); ch.forEach((id) => counted.add(id)); }
    for (const id of cells) if (!counted.has(id)) ah += one(id);
    const boards = ids.reduce((s, id) => s + (R.get(id)!.type.device === 'esp32' ? R.get(id)!.s.current ?? 0 : 0), 0), motors = loads.reduce((s, l) => s + l.current, 0), amps = boards + motors;
    const t = runtimeOf(ah, amps), v: Verdict = t < LIMITS.runBad.value ? 'bad' : t < LIMITS.runGood.value ? 'watch' : 'good';
    out.push({
      kind: 'battery', verdict: v, parts: cells, at: P.get(cells[0])?.body.pos,
      title: `靜止續航${timeText(t)}`,
      why: `電池可用 ${ah.toFixed(2)} Ah；放著不動、撐住現在的姿勢時，控制板約 ${boards.toFixed(2)} A、馬達約 ${motors.toFixed(2)} A。走動、加速會更耗電，這是最樂觀的估計；實際看測試結果的續航。`,
      fix: v === 'good' ? '不用改。' : `換容量大一點的電池（要 ${timeText(LIMITS.runGood.value)}約需 ${((amps * LIMITS.runGood.value) / 3600).toFixed(2)} Ah 可用電量），或讓費力的關節少出力。`,
      basis: `續航＝容量 × 可用比例 ÷ 平均電流；馬達電流＝撐住姿勢的扭力 ÷ 每安培扭力 + 待機電流；直流馬達再加空轉電流，當作輪子一直在轉。${src(LIMITS.runBad)}；${src(LIMITS.runGood)}。`,
    });
  }

  out.push(...motorItems, ...findings.map((f) => fromFinding(f, P)).filter((x): x is Insight => !!x));
  const rank = { bad: 0, watch: 1, good: 2 };
  return out.map((x, i) => [x, i] as const).sort((a, b) => rank[a[0].verdict] - rank[b[0].verdict] || a[1] - b[1]).map(([x]) => x);
}
