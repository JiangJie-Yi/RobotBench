/**
 * 加工板：在板或草圖輪廓上開孔、開槽、挖凹槽、倒角、圓角。
 *
 * 做法（不用 CSG 函式庫）：
 * 1. 角落的倒角／圓角是平面問題，直接改輪廓。
 * 2. 沿 z 切成幾層。每層是「外形 − 這一層有開的孔」，孔不能互相交疊，也不能碰到板邊。
 * 3. 每層的平面區域：把孔接到外框上（橋接），耳切法切三角形，再用 Hertel–Mehlhorn 合併成凸多邊形。
 * 4. 每塊凸多邊形擠出成 prism。這些凸塊同時是碰撞形狀與重量來源，
 *    所以體積、重心、慣量就是凸塊加總，碰撞形狀也不會蓋住孔與槽。
 *
 * 近似：
 * - 圓孔、長槽用多邊形，頂點半徑解成「多邊形面積 = 真實面積」，體積準確；慣量差在萬分之幾。
 * - 角落圓角用折線，中間點的半徑解成面積等於真正圓弧（arcRadius），面積準確。
 * - 上下緣的倒角／圓角、孔口倒角（沉頭）用階梯近似：分 steps 層，每層用該層中間高度的內縮量。
 */
import { combine, moveProps, type MassProps, type Vec3 } from './math.ts';
import { area, polyProblem, prism, prismTris, unitProps, type Poly, type Shape } from './shapes.ts';

export type Pt = readonly [number, number];
export type Side = 'top' | 'bottom';
/** through：貫穿。depth：從 side 那一面往內挖多深（m），預設從上面；depth ≥ 板厚也算貫穿 */
export type Depth = { through: true } | { depth: number; side?: Side };
/**
 * 倒角／圓角的位置：
 * - 數字：輪廓第幾個頂點的直立邊（平面上的倒角、圓角，精確）
 * - 'top' | 'bottom'：外輪廓上緣／下緣一整圈（階梯近似）
 * - { feature, side }：第幾個特徵（孔、槽、凹槽）的孔口，例如沉頭（階梯近似）
 */
export type Edge = number | Side | { feature: number; side: Side };
export type Feature =
  /** 圓孔；at 為中心，d 為直徑 */
  | ({ kind: 'hole'; at: Pt; d: number } & Depth)
  /** 長槽：兩端半圓；len 為兩個圓心的距離，w 為槽寬，angle 為長軸與 x 軸的夾角（rad） */
  | ({ kind: 'slot'; at: Pt; len: number; w: number; angle?: number } & Depth)
  /** 任意輪廓的凹槽；depth ≥ 板厚就是挖穿的窗口 */
  | { kind: 'pocket'; poly: Poly; depth: number; side?: Side }
  | { kind: 'chamfer' | 'fillet'; edge: Edge; r: number };

/**
 * 對零件自己的 y = 0 鏡射（左右對稱的另一邊）。輪廓同時要反轉頂點順序（見 mirrorOutline），
 * 所以頂點編號 i 換成 n − 1 − i；孔、槽、凹槽的 y 反號，槽角度反號；指向其他特徵的編號不變。
 */
export function mirrorFeatures(fs: readonly Feature[], n: number): Feature[] {
  const flip = (p: Pt): [number, number] => [p[0], -p[1]];
  return fs.map((f): Feature => {
    if (f.kind === 'hole') return { ...f, at: flip(f.at) };
    if (f.kind === 'slot') return { ...f, at: flip(f.at), angle: -(f.angle ?? 0) };
    if (f.kind === 'pocket') return { ...f, poly: [...f.poly].reverse().map(flip) };
    return typeof f.edge === 'number' ? { ...f, edge: (((n - 1 - f.edge) % n) + n) % n } : { ...f };
  });
}

export interface MachineOptions {
  /** 一整圈圓分幾段（4 的倍數），越多越像圓，碰撞塊也越多 */
  seg?: number;
  /** 上下緣倒角、圓角、沉頭分幾層 */
  steps?: number;
}
export interface Piece { poly: Pt[]; z0: number; z1: number }
export interface Problem { feature: number; message: string }
export interface Machined {
  /** 倒角、圓角之後的外輪廓（逆時針） */
  outline: Pt[];
  h: number;
  /** 凸塊；每塊是 z0..z1 之間的直柱 */
  pieces: Piece[];
  /** 有用到的特徵編號 */
  used: number[];
  /** 不能用的特徵與原因 */
  problems: Problem[];
}

type P2 = [number, number];
/** 孔壁與板邊、孔與孔之間至少要留的距離 */
export const MIN_WALL = 1e-5;

// ── 平面工具
const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const same = (a: Pt, b: Pt) => a[0] === b[0] && a[1] === b[1];
const ccw = (p: readonly Pt[]): P2[] => (area(p) < 0 ? [...p].reverse() : [...p]).map((q) => [q[0], q[1]]);
/** 正規化的轉向：sin（夾角） */
const turn = (a: Pt, b: Pt, c: Pt) => cross(a, b, c) / ((dist(a, b) * dist(b, c)) || 1);

export function pointInPoly(p: Pt, poly: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}
function pointSeg(p: Pt, a: Pt, b: Pt) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
function segsCross(a: Pt, b: Pt, c: Pt, d: Pt) {
  const d1 = cross(a, b, c), d2 = cross(a, b, d), d3 = cross(c, d, a), d4 = cross(c, d, b);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}
const segDist = (a: Pt, b: Pt, c: Pt, d: Pt) => (segsCross(a, b, c, d) ? 0 : Math.min(pointSeg(a, c, d), pointSeg(b, c, d), pointSeg(c, a, b), pointSeg(d, a, b)));
/** 兩個多邊形邊界之間的最短距離；相交為 0 */
export function polyGap(a: readonly Pt[], b: readonly Pt[]) {
  let m = Infinity;
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) m = Math.min(m, segDist(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length]));
  return m;
}

// ── 外形
/**
 * 長圓（len = 0 是圓），逆時針。n 段，頂點從半格開始，所以上下兩條直邊是水平的；
 * 頂點半徑 R 解 (n/2)R²sin(2π/n) + 2·len·R·cos(π/n) = πr² + 2r·len，讓面積等於真實形狀。
 */
export function roundPoly(c: Pt, len: number, r: number, angle: number, seg: number): P2[] {
  const n = Math.max(8, Math.round(seg / 4) * 4), a = (2 * Math.PI) / n;
  const A = (n / 2) * Math.sin(a), B = 2 * len * Math.cos(a / 2), C = -(Math.PI * r * r + 2 * r * len);
  const R = (-B + Math.sqrt(B * B - 4 * A * C)) / (2 * A), ca = Math.cos(angle), sa = Math.sin(angle);
  return Array.from({ length: n }, (_, i) => {
    const t = (i + 0.5) * a, x = R * Math.cos(t) + (Math.cos(t) > 0 ? len / 2 : -len / 2), y = R * Math.sin(t);
    return [c[0] + x * ca - y * sa, c[1] + x * sa + y * ca];
  });
}
/**
 * 角落圓角的折線：兩端是切點（半徑 r），中間 m−1 個點放在半徑 ρ，
 * 解 (m−2)·sin(a)·ρ² + 2r·sin(a)·ρ = r²·sweep（a = sweep/m），讓折線圍出的面積等於真正的圓弧。
 */
export function arcRadius(r: number, sweep: number, m: number) {
  const a = sweep / m, A = (m - 2) * Math.sin(a), B = 2 * r * Math.sin(a), C = -r * r * sweep;
  return A < 1e-15 ? -C / B : (-B + Math.sqrt(B * B - 4 * A * C)) / (2 * A);
}
/** 每段弦長的上限（m）。只是建模取捨：越小越圓，但每段孔壁都會多一塊碰撞形狀 */
export const CHORD = 0.002;
/** 孔的分段：弦長不超過 CHORD，至少 8 段、最多 seg 段，取 4 的倍數 */
export const holeSegs = (d: number, seg: number) => Math.min(Math.max(8, Math.round(seg / 4) * 4), Math.max(8, 4 * Math.ceil((Math.PI * d) / (4 * CHORD))));
const arcSegs = (sweep: number, seg: number) => Math.max(2, Math.round((seg * sweep) / (2 * Math.PI)));

/** 在逆時針輪廓的頂點做倒角／圓角。corners 的鍵是逆時針順序的頂點編號 */
function cornered(p: P2[], corners: Map<number, { kind: 'chamfer' | 'fillet'; r: number }>, seg: number): P2[] | string {
  const n = p.length, cut: number[] = new Array(n).fill(0), out: P2[] = [];
  const info = p.map((V, i) => {
    const c = corners.get(i), prev = p[(i + n - 1) % n], next = p[(i + 1) % n];
    if (!c) return null;
    const l1 = dist(prev, V), l2 = dist(V, next);
    const u1: P2 = [(V[0] - prev[0]) / l1, (V[1] - prev[1]) / l1], u2: P2 = [(next[0] - V[0]) / l2, (next[1] - V[1]) / l2];
    const theta = Math.acos(Math.max(-1, Math.min(1, -(u1[0] * u2[0] + u1[1] * u2[1])))), half = theta / 2;
    if (Math.PI - theta < 1e-6) return null;
    const tl = c.kind === 'chamfer' ? c.r : c.r / Math.tan(half);
    cut[i] = tl;
    return { ...c, V, u1, u2, tl, half, theta, s: Math.sign(u1[0] * u2[1] - u1[1] * u2[0]) };
  });
  for (let i = 0; i < n; i++) if (cut[i] + cut[(i + 1) % n] > dist(p[i], p[(i + 1) % n]) + 1e-12) return `第 ${i + 1}–${((i + 1) % n) + 1} 點之間的邊太短，放不下倒角／圓角`;
  for (let i = 0; i < n; i++) {
    const k = info[i];
    if (!k) { out.push(p[i]); continue; }
    const T1: P2 = [k.V[0] - k.u1[0] * k.tl, k.V[1] - k.u1[1] * k.tl], T2: P2 = [k.V[0] + k.u2[0] * k.tl, k.V[1] + k.u2[1] * k.tl];
    out.push(T1);
    if (k.kind === 'fillet') {
      const bx = -k.u1[0] + k.u2[0], by = -k.u1[1] + k.u2[1], bl = Math.hypot(bx, by), d = k.r / Math.sin(k.half);
      const C: P2 = [k.V[0] + (bx / bl) * d, k.V[1] + (by / bl) * d], a1 = Math.atan2(T1[1] - C[1], T1[0] - C[0]);
      const sweep = Math.PI - k.theta, m = arcSegs(sweep, seg), rho = arcRadius(k.r, sweep, m);
      for (let j = 1; j < m; j++) { const a = a1 + k.s * (sweep * j) / m; out.push([C[0] + rho * Math.cos(a), C[1] + rho * Math.sin(a)]); }
    }
    out.push(T2);
  }
  // 倒角剛好吃掉整條邊時會有重複點
  return out.filter((q, i) => !same(q, out[(i + 1) % out.length]) || out.length <= 3);
}

/** 逆時針多邊形往內平移 t（負值往外）。尖角轉不過去、邊翻轉時傳回 null */
export function offsetPoly(p: readonly Pt[], t: number): P2[] | null {
  if (t === 0) return p.map((q) => [q[0], q[1]]);
  const n = p.length, nor = p.map((a, i) => { const b = p[(i + 1) % n], l = dist(a, b); return [-(b[1] - a[1]) / l, (b[0] - a[0]) / l] as P2; });
  const out: P2[] = [];
  for (let i = 0; i < n; i++) {
    const n1 = nor[(i + n - 1) % n], n2 = nor[i], k = 1 + n1[0] * n2[0] + n1[1] * n2[1];
    if (k < 1e-6) return null;
    out.push([p[i][0] + ((n1[0] + n2[0]) * t) / k, p[i][1] + ((n1[1] + n2[1]) * t) / k]);
  }
  for (let i = 0; i < n; i++) {
    const a = p[i], b = p[(i + 1) % n], c = out[i], d = out[(i + 1) % n];
    if ((b[0] - a[0]) * (d[0] - c[0]) + (b[1] - a[1]) * (d[1] - c[1]) <= 0) return null;
  }
  return polyProblem(out) ? null : out;
}

// ── 區域 → 凸塊
/** 把孔接到外框，變成一條（自己貼著自己的）邊界；外框逆時針、孔逆時針傳入 */
function bridge(outer: P2[], holes: P2[][]): P2[] {
  let poly = outer.slice();
  const walls: [Pt, Pt][] = [];
  for (const q of [outer, ...holes]) q.forEach((a, i) => walls.push([a, q[(i + 1) % q.length]]));
  const maxX = (q: P2[]) => Math.max(...q.map((v) => v[0]));
  for (const hi of holes.map((_, i) => i).sort((a, b) => maxX(holes[b]) - maxX(holes[a]))) {
    const hole = holes[hi].slice().reverse();
    let mi = 0;
    hole.forEach((v, i) => { if (v[0] > hole[mi][0] || (v[0] === hole[mi][0] && v[1] > hole[mi][1])) mi = i; });
    const M = hole[mi];
    const seen = new Set<string>(), cands: P2[] = [];
    for (const v of poly) { const k = `${v[0]},${v[1]}`; if (!seen.has(k)) { seen.add(k); cands.push(v); } }
    cands.sort((a, b) => dist(a, M) - dist(b, M));
    let pick = -1;
    for (const P of cands) {
      if (!visible(M, P, walls)) continue;
      // P 可能出現好幾次（之前的橋），挑方向 M 落在它內側夾角裡的那一個
      pick = poly.findIndex((v, i) => same(v, P) && inWedge(poly[(i + poly.length - 1) % poly.length], v, poly[(i + 1) % poly.length], M));
      if (pick >= 0) break;
    }
    if (pick < 0) throw new Error('孔接不到外框');
    const P = poly[pick];
    walls.push([M, P]);
    poly = [...poly.slice(0, pick + 1), ...hole.slice(mi), ...hole.slice(0, mi + 1), P, ...poly.slice(pick + 1)];
  }
  return poly;
}
function visible(M: Pt, P: Pt, walls: readonly (readonly [Pt, Pt])[]) {
  for (const [a, b] of walls) {
    const touches = same(a, M) || same(b, M) || same(a, P) || same(b, P);
    if (touches) {
      // 共用端點的邊只怕共線重疊
      const o = same(a, M) || same(a, P) ? b : a, e = same(a, M) || same(b, M) ? M : P, f = e === M ? P : M;
      if (Math.abs(cross(e, f, o)) < 1e-18 && (o[0] - e[0]) * (f[0] - e[0]) + (o[1] - e[1]) * (f[1] - e[1]) > 0) return false;
      continue;
    }
    if (segDist(M, P, a, b) < 1e-12) return false;
  }
  return true;
}
function inWedge(a: Pt, v: Pt, b: Pt, m: Pt) {
  const ang = (p: Pt) => Math.atan2(p[1] - v[1], p[0] - v[0]), norm = (x: number) => { const t = x % (2 * Math.PI); return t <= 0 ? t + 2 * Math.PI : t; };
  const base = ang(b), span = same(a, b) ? 2 * Math.PI : norm(ang(a) - base), dm = norm(ang(m) - base);
  return dm > 1e-12 && dm < span - 1e-12;
}
/** 耳切法；傳回點的編號 */
function earcut(poly: P2[]): [number, number, number][] {
  const idx = poly.map((_, i) => i), out: [number, number, number][] = [];
  const inTri = (p: Pt, a: Pt, b: Pt, c: Pt) => cross(a, b, p) >= -1e-20 && cross(b, c, p) >= -1e-20 && cross(c, a, p) >= -1e-20;
  while (idx.length > 3) {
    let done = false;
    for (let k = 0; k < idx.length && !done; k++) {
      const ia = idx[(k + idx.length - 1) % idx.length], ib = idx[k], ic = idx[(k + 1) % idx.length], a = poly[ia], b = poly[ib], c = poly[ic];
      if (same(a, b) || same(b, c)) { idx.splice(k, 1); done = true; break; }
      const s = turn(a, b, c);
      if (Math.abs(s) < 1e-12) {
        // 共線的中間點可以直接拿掉；折返的尖刺不行
        if ((a[0] - b[0]) * (c[0] - b[0]) + (a[1] - b[1]) * (c[1] - b[1]) < 0) { idx.splice(k, 1); done = true; }
        continue;
      }
      if (s < 0) continue;
      if (idx.some((j) => j !== ia && j !== ib && j !== ic && !same(poly[j], a) && !same(poly[j], b) && !same(poly[j], c) && inTri(poly[j], a, b, c))) continue;
      out.push([ia, ib, ic]);
      idx.splice(k, 1);
      done = true;
    }
    if (!done) throw new Error('切三角形失敗');
  }
  if (idx.length === 3 && turn(poly[idx[0]], poly[idx[1]], poly[idx[2]]) > 1e-12) out.push([idx[0], idx[1], idx[2]]);
  return out;
}
const isConvex = (p: readonly Pt[]) => p.every((b, i) => turn(p[(i + p.length - 1) % p.length], b, p[(i + 1) % p.length]) >= -1e-9);
const dropStraight = (p: P2[]) => p.filter((b, i) => Math.abs(turn(p[(i + p.length - 1) % p.length], b, p[(i + 1) % p.length])) > 1e-9);

/** 外框（逆時針）扣掉一組不相交的孔（逆時針），切成凸多邊形 */
export function convexPieces(outer: readonly Pt[], holes: readonly (readonly Pt[])[] = []): P2[][] {
  const o = ccw(outer), hs = holes.map(ccw);
  if (!hs.length && isConvex(o)) return [dropStraight(o)];
  const poly = bridge(o, hs), tris = earcut(poly);
  const want = area(o) - hs.reduce((s, q) => s + area(q), 0), got = tris.reduce((s, [a, b, c]) => s + cross(poly[a], poly[b], poly[c]) / 2, 0);
  if (Math.abs(got - want) > 1e-9 * Math.abs(area(o)) + 1e-18) throw new Error('切三角形失敗');
  // 同座標的點視為同一個點，才能跨過橋合併
  const ids = new Map<string, number>(), pts: P2[] = [];
  const id = (v: P2) => { const k = `${v[0]},${v[1]}`; if (!ids.has(k)) { ids.set(k, pts.length); pts.push(v); } return ids.get(k)!; };
  const pieces: (number[] | null)[] = tris.map((t) => t.map((i) => id(poly[i])));
  const owner = new Map<string, number>();
  const own = (p: number[], n: number) => p.forEach((a, i) => owner.set(`${a}>${p[(i + 1) % p.length]}`, n));
  pieces.forEach((p, n) => own(p!, n));
  // Hertel–Mehlhorn：長的對角線先拿掉
  const diag = [...owner.keys()].map((k) => k.split('>').map(Number)).filter(([a, b]) => a < b && owner.has(`${b}>${a}`));
  diag.sort((x, y) => dist(pts[y[0]], pts[y[1]]) - dist(pts[x[0]], pts[x[1]]));
  for (const [a, b] of diag) {
    const P = owner.get(`${a}>${b}`), Q = owner.get(`${b}>${a}`);
    if (P === undefined || Q === undefined || P === Q) continue;
    const p = pieces[P]!, q = pieces[Q]!;
    const i = p.indexOf(b), j = q.indexOf(a);
    const ps = [...p.slice(i), ...p.slice(0, i)], qs = [...q.slice(j), ...q.slice(0, j)];
    // ps = b … a，qs = a … b
    if (ps[ps.length - 1] !== a || qs[qs.length - 1] !== b) continue;
    const m = [...ps, ...qs.slice(1, -1)];
    if (new Set(m).size !== m.length || !isConvex(m.map((k) => pts[k]))) continue;
    pieces[P] = m; pieces[Q] = null;
    owner.delete(`${a}>${b}`); owner.delete(`${b}>${a}`);
    own(m, P);
  }
  return pieces.filter((p): p is number[] => !!p).map((p) => dropStraight(p.map((k) => pts[k])));
}

// ── 特徵
const isCut = (f: Feature): f is Extract<Feature, { kind: 'hole' | 'slot' | 'pocket' }> => f.kind === 'hole' || f.kind === 'slot' || f.kind === 'pocket';
const fin = (...v: number[]) => v.every(Number.isFinite);
function basicProblem(f: Feature, i: number, all: readonly Feature[], n: number, h: number): string | null {
  if (isCut(f)) {
    const dep = 'through' in f && f.through ? h : (f as { depth: number }).depth;
    if (!fin(dep) || dep <= 0) return '深度要大於 0';
    if (f.kind === 'hole' && !(fin(f.d, f.at[0], f.at[1]) && f.d > 0)) return '孔徑要大於 0';
    if (f.kind === 'slot' && !(fin(f.w, f.len, f.at[0], f.at[1], f.angle ?? 0) && f.w > 0 && f.len >= 0)) return '槽寬要大於 0、長度不可為負';
    if (f.kind === 'pocket') { const p = polyProblem(f.poly); if (p) return `凹槽輪廓：${p}`; }
    return null;
  }
  if (!fin(f.r) || f.r <= 0) return '尺寸要大於 0';
  const e = f.edge;
  if (typeof e === 'number') return Number.isInteger(e) && e >= 0 && e < n ? null : '頂點編號超出範圍';
  if (typeof e === 'object') {
    const t = all[e.feature];
    if (!t || !isCut(t) || e.feature === i) return '找不到要倒角的孔';
    if (f.r >= h) return '孔口倒角不能比板厚還深';
    return null;
  }
  return f.r >= h ? '倒角／圓角不能比板厚還深' : null;
}

interface Layer { z0: number; z1: number; outer: P2[]; cuts: { poly: P2[]; src: number }[] }
/** 距離表面 u 處，倒角／圓角往內縮多少 */
const inset = (kind: 'chamfer' | 'fillet', r: number, u: number) => (u >= r ? 0 : kind === 'chamfer' ? r - u : r - Math.sqrt(Math.max(0, r * r - (r - u) * (r - u))));

function layers(base: P2[], baseIdx: (i: number) => number, h: number, fs: readonly Feature[], use: readonly number[], seg: number, steps: number): Layer[] | Problem {
  const corners = new Map<number, { kind: 'chamfer' | 'fillet'; r: number }>();
  for (const i of use) { const f = fs[i]; if ((f.kind === 'chamfer' || f.kind === 'fillet') && typeof f.edge === 'number') { const k = baseIdx(f.edge); if (corners.has(k)) return { feature: i, message: '這個頂點已經有倒角／圓角' }; corners.set(k, { kind: f.kind, r: f.r }); } }
  const outline = cornered(base, corners, seg);
  if (typeof outline === 'string') return { feature: use[use.length - 1], message: outline };
  const pr = polyProblem(outline);
  if (pr) return { feature: use[use.length - 1], message: `倒角／圓角後的輪廓：${pr}` };
  const z = new Set([-h / 2, h / 2]);
  const depthOf = (f: Feature) => ('through' in f && f.through ? h : Math.min(h, (f as { depth: number }).depth));
  const sideOf = (f: Feature) => ('side' in f && f.side === 'bottom' ? 'bottom' : 'top');
  const edges: { kind: 'chamfer' | 'fillet'; r: number; side: Side; feature: number | null; src: number }[] = [];
  for (const i of use) {
    const f = fs[i];
    if (isCut(f)) { const d = depthOf(f); if (d < h - 1e-9) z.add(sideOf(f) === 'top' ? h / 2 - d : -h / 2 + d); }
    else if (typeof f.edge !== 'number') {
      const side = typeof f.edge === 'object' ? f.edge.side : f.edge, feature = typeof f.edge === 'object' ? f.edge.feature : null;
      if (feature !== null && !use.includes(feature)) return { feature: i, message: '要倒角的孔沒有用到' };
      edges.push({ kind: f.kind, r: f.r, side, feature, src: i });
      for (let k = 1; k <= steps; k++) z.add(side === 'top' ? h / 2 - (f.r * k) / steps : -h / 2 + (f.r * k) / steps);
    }
  }
  const zs = [...z].sort((a, b) => a - b).filter((v, i, a) => i === 0 || v - a[i - 1] > 1e-9);
  const cutPoly = new Map<number, P2[]>();
  for (const i of use) {
    const f = fs[i];
    if (f.kind === 'hole') cutPoly.set(i, roundPoly(f.at, 0, f.d / 2, 0, holeSegs(f.d, seg)));
    if (f.kind === 'slot') cutPoly.set(i, roundPoly(f.at, f.len, f.w / 2, f.angle ?? 0, holeSegs(f.w, seg)));
    if (f.kind === 'pocket') cutPoly.set(i, ccw(f.poly));
  }
  const out: Layer[] = [];
  for (let k = 0; k + 1 < zs.length; k++) {
    const z0 = zs[k], z1 = zs[k + 1], zm = (z0 + z1) / 2, u = (s: Side) => (s === 'top' ? h / 2 - zm : zm + h / 2);
    let t = 0, by = -1;
    for (const e of edges) if (e.feature === null) { const v = inset(e.kind, e.r, u(e.side)); if (v > t) { t = v; by = e.src; } }
    const outer = offsetPoly(outline, t);
    if (!outer) return { feature: by, message: '外緣倒角／圓角太大，輪廓縮不進去' };
    const cuts: Layer['cuts'] = [];
    for (const i of use) {
      const f = fs[i];
      if (!isCut(f)) continue;
      const d = depthOf(f), s = sideOf(f);
      if (!(d >= h - 1e-9 || (s === 'top' ? zm > h / 2 - d : zm < -h / 2 + d))) continue;
      let g = 0, gby = i;
      for (const e of edges) if (e.feature === i) { const v = inset(e.kind, e.r, u(e.side)); if (v > g) { g = v; gby = e.src; } }
      const poly = offsetPoly(cutPoly.get(i)!, -g);
      if (!poly) return { feature: gby, message: '孔口倒角做不出來' };
      cuts.push({ poly, src: g > 0 ? gby : i });
    }
    // 孔要在板內、彼此不交疊；完全被別的孔包住的（例如沉頭裡的穿孔）在這一層不用算
    for (const c of cuts) if (!pointInPoly(c.poly[0], outer) || polyGap(c.poly, outer) <= MIN_WALL) return { feature: c.src, message: '超出板邊或離板邊太近（壁厚要大於 0.01 mm）' };
    const keep = cuts.filter((c, a) => !cuts.some((o, b) => b !== a && polyGap(c.poly, o.poly) > MIN_WALL && pointInPoly(c.poly[0], o.poly)));
    for (let a = 0; a < keep.length; a++) for (let b = a + 1; b < keep.length; b++) if (polyGap(keep[a].poly, keep[b].poly) <= MIN_WALL) return { feature: Math.max(keep[a].src, keep[b].src), message: `和特徵 ${Math.min(keep[a].src, keep[b].src) + 1} 交疊或太近（壁厚要大於 0.01 mm）` };
    out.push({ z0, z1, outer, cuts: keep });
  }
  return out;
}

function piecesOf(ls: Layer[]): Piece[] {
  return ls.flatMap((l) => convexPieces(l.outer, l.cuts.map((c) => c.poly)).map((poly) => ({ poly, z0: l.z0, z1: l.z1 })));
}

const cache = new Map<string, Machined>();
/** 算出加工後的凸塊；有問題的特徵會跳過並列在 problems */
export function machine(base: Poly, h: number, features: readonly Feature[], opt: MachineOptions = {}): Machined {
  const seg = Math.max(8, Math.round((opt.seg ?? 16) / 4) * 4), steps = Math.max(1, Math.round(opt.steps ?? 3));
  const key = JSON.stringify([base, h, features, seg, steps]);
  const hit = cache.get(key);
  if (hit) return hit;
  const flip = area(base) < 0, n = base.length, b = ccw(base), idx = (i: number) => (flip ? n - 1 - i : i);
  const used: number[] = [], problems: Problem[] = [];
  type Ok = { ls: Layer[]; pieces: Piece[] };
  const tryUse = (u: number[]): Ok | Problem => {
    const r = layers(b, idx, h, features, u, seg, steps);
    if (!Array.isArray(r)) return r;
    try { return { ls: r, pieces: piecesOf(r) }; } catch (e) { return { feature: u.length ? u[u.length - 1] : -1, message: (e as Error).message }; }
  };
  const first = tryUse([]);
  // 外形本身切不開（理論上 polyProblem 已擋掉）：退回整片直柱，凸包碰撞
  let best: Ok = 'feature' in first ? { ls: [{ z0: -h / 2, z1: h / 2, outer: b, cuts: [] }], pieces: [{ poly: b, z0: -h / 2, z1: h / 2 }] } : first;
  if ('feature' in first) problems.push(first);
  else features.forEach((f, i) => {
    const bp = basicProblem(f, i, features, n, h);
    if (bp) { problems.push({ feature: i, message: bp }); return; }
    const r = tryUse([...used, i]);
    if ('feature' in r) { problems.push({ feature: i, message: r.message }); return; }
    used.push(i); best = r;
  });
  // 倒角圓角後的輪廓：取最大（沒有內縮）的那一層
  const flat = best.ls.reduce((m, l) => (area(l.outer) > area(m.outer) ? l : m), best.ls[0]);
  const res: Machined = { outline: flat.outer, h, pieces: best.pieces, used, problems };
  if (cache.size > 64) cache.delete(cache.keys().next().value!);
  cache.set(key, res);
  return res;
}

/** 碰撞＋重量用的形狀（全部是凸的 prism） */
export function machinedShapes(m: Machined, look: string, o: Partial<Pick<Shape, 'visible'>> = {}): Shape[] {
  return m.pieces.map((p) => prism(p.poly, p.z1 - p.z0, look, [0, 0, (p.z0 + p.z1) / 2], o));
}
/** 密度為 1 時的體積、重心、慣量（對重心） */
export function machinedProps(m: Machined): MassProps {
  return combine(m.pieces.map((p) => moveProps(unitProps({ kind: 'prism', poly: p.poly, h: p.z1 - p.z0 }), { pos: [0, 0, (p.z0 + p.z1) / 2], rot: [1, 0, 0, 0] })));
}
/** 顯示用三角網格，格式同 doc.meshes 的 tris（每 9 個數一個三角形，單位公尺）。每塊各自封閉，體積可直接加總 */
export function machinedTris(m: Machined): Float32Array {
  const out: number[] = [];
  for (const p of m.pieces) {
    const t = prismTris(p.poly, p.z1 - p.z0), zc = (p.z0 + p.z1) / 2;
    for (let i = 0; i < t.length; i += 3) out.push(t[i], t[i + 1], t[i + 2] + zc);
  }
  return new Float32Array(out);
}
/** 放進 doc.meshes 用的名稱；內容一樣名稱就一樣 */
export function machinedKey(base: Poly, h: number, features: readonly Feature[], opt: MachineOptions = {}) {
  const s = JSON.stringify([base, h, features, opt.seg ?? 16, opt.steps ?? 3]);
  let a = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) a = Math.imul(a ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return `machined-${a.toString(16)}-${s.length}`;
}
/** 點是否在任何凸塊裡（零件座標） */
export function insideSolid(m: Machined, p: Vec3): boolean {
  return m.pieces.some((q) => p[2] >= q.z0 && p[2] <= q.z1 && q.poly.every((a, i) => cross(a, q.poly[(i + 1) % q.poly.length], [p[0], p[1]]) >= 0));
}
