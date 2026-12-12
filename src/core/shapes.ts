/** 外形。物理、3D 畫面、重量計算用同一份 */
import { at, combine, ID, moveProps, type MassProps, type Pose, type Quat, type Sym, type Vec3, ZERO } from './math.ts';

export type Geom =
  | { kind: 'box'; size: Vec3 }
  /** 軸向 z；ri 為內半徑 */
  | { kind: 'cyl'; r: number; h: number; ri?: number }
  | { kind: 'sphere'; r: number }
  /** h 為中間圓柱段長度 */
  | { kind: 'capsule'; r: number; h: number }
  /** 多邊形沿 z 拉伸，中心在 z=0；頂點逆時針 */
  | { kind: 'prism'; poly: readonly (readonly [number, number])[]; h: number }
  | { kind: 'mesh'; mesh: string; scale: number };

export type Shape = Geom & Pose & {
  look: string;
  /** 參與碰撞與重量 */
  solid: boolean;
  visible: boolean;
  /** 相對密度，只用來分配整顆零件的重量 */
  weight: number;
  /** 屬於會動的那一端（馬達軸、伺服輸出盤） */
  moving: boolean;
  /** 碰撞摩擦係數；沒給就用零件的 */
};
type Opt = Partial<Pick<Shape, 'solid' | 'visible' | 'weight' | 'moving'>> & { rot?: Quat };
const make = (g: Geom, look: string, pos: Vec3, o: Opt = {}): Shape => ({ ...g, pos, rot: o.rot ?? ID, look, solid: o.solid ?? true, visible: o.visible ?? true, weight: o.weight ?? 1, moving: o.moving ?? false });
export const box = (size: Vec3, look: string, pos: Vec3 = ZERO, o?: Opt) => make({ kind: 'box', size }, look, pos, o);
export const cyl = (r: number, h: number, look: string, pos: Vec3 = ZERO, o?: Opt & { ri?: number }) => make({ kind: 'cyl', r, h, ...(o?.ri ? { ri: o.ri } : {}) }, look, pos, o);
export const sphere = (r: number, look: string, pos: Vec3 = ZERO, o?: Opt) => make({ kind: 'sphere', r }, look, pos, o);
export const capsule = (r: number, h: number, look: string, pos: Vec3 = ZERO, o?: Opt) => make({ kind: 'capsule', r, h }, look, pos, o);
export const prism = (poly: readonly (readonly [number, number])[], h: number, look: string, pos: Vec3 = ZERO, o?: Opt) => make({ kind: 'prism', poly, h }, look, pos, o);
/** 只有外觀，不算重量也不碰撞 */
export const decor = (s: Shape): Shape => ({ ...s, solid: false, weight: 0 });

// ── 多邊形
export type Poly = readonly (readonly [number, number])[];
export const area = (p: Poly) => p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;
/** 頂點要至少三個、面積夠大、邊不互相交叉 */
export function polyProblem(p: Poly): string | null {
  if (p.length < 3) return '至少要三個點';
  if (Math.abs(area(p)) < 1e-8) return '面積太小';
  const side = (a: readonly number[], b: readonly number[], c: readonly number[]) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  for (let i = 0; i < p.length; i++) for (let j = i + 2; j < p.length; j++) {
    if (i === 0 && j === p.length - 1) continue;
    const a = p[i], b = p[i + 1], c = p[j], d = p[(j + 1) % p.length];
    if (side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b)) return '邊線互相交叉';
  }
  return null;
}
/** 切成三角形（耳切法） */
export function triangulate(poly: Poly): [number, number, number][] {
  const idx = poly.map((_, i) => i);
  if (area(poly) < 0) idx.reverse();
  const out: [number, number, number][] = [];
  const cr = (a: number, b: number, c: number) => (poly[b][0] - poly[a][0]) * (poly[c][1] - poly[a][1]) - (poly[b][1] - poly[a][1]) * (poly[c][0] - poly[a][0]);
  while (idx.length > 3) {
    let cut = false;
    for (let i = 0; i < idx.length; i++) {
      const a = idx[(i + idx.length - 1) % idx.length], b = idx[i], c = idx[(i + 1) % idx.length], k = cr(a, b, c);
      if (k < 0) continue;
      if (k > 1e-14 && idx.some((p) => p !== a && p !== b && p !== c && cr(a, b, p) >= 0 && cr(b, c, p) >= 0 && cr(c, a, p) >= 0)) continue;
      if (k > 1e-14) out.push([a, b, c]);
      idx.splice(i, 1);
      cut = true;
      break;
    }
    if (!cut) break;
  }
  if (idx.length === 3 && cr(idx[0], idx[1], idx[2]) > 1e-14) out.push([idx[0], idx[1], idx[2]]);
  return out;
}

// ── 匯入的模型：每 9 個數一個三角形，單位公尺
export interface MeshData { name: string; tris: Float32Array }
export type Meshes = Record<string, MeshData>;
export function parseStl(buf: ArrayBuffer): Float32Array {
  const view = new DataView(buf);
  if (buf.byteLength >= 84 && buf.byteLength === 84 + 50 * view.getUint32(80, true)) {
    const n = view.getUint32(80, true), out = new Float32Array(n * 9);
    for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) out[i * 9 + k] = view.getFloat32(84 + i * 50 + 12 + k * 4, true);
    return out;
  }
  const nums = [...new TextDecoder().decode(buf).matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].flatMap((m) => [+m[1], +m[2], +m[3]]);
  if (!nums.length || nums.length % 9 || nums.some((v) => !Number.isFinite(v))) throw new Error('不是有效的 STL 檔');
  return new Float32Array(nums);
}
/** 每條邊都剛好被兩個三角形共用才算封閉，體積才有意義 */
export function isClosed(t: Float32Array) {
  const id = new Map<string, number>(), edges = new Map<string, number>();
  const v = (i: number) => { const k = `${t[i].toPrecision(6)},${t[i + 1].toPrecision(6)},${t[i + 2].toPrecision(6)}`; if (!id.has(k)) id.set(k, id.size); return id.get(k)!; };
  for (let i = 0; i < t.length; i += 9) { const f = [v(i), v(i + 3), v(i + 6)]; for (let k = 0; k < 3; k++) { const a = f[k], b = f[(k + 1) % 3]; if (a === b) continue; edges.set(`${a}_${b}`, (edges.get(`${a}_${b}`) ?? 0) + 1); } }
  for (const [e, n] of edges) { const [a, b] = e.split('_'); if (edges.get(`${b}_${a}`) !== n) return false; }
  return true;
}
function triProps(t: ArrayLike<number>, k: number): MassProps {
  let vol = 0; const c = [0, 0, 0], q = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < t.length; i += 9) {
    const p = [0, 3, 6].map((o) => [t[i + o] * k, t[i + o + 1] * k, t[i + o + 2] * k]);
    const [a, b, d] = p;
    const v = (a[0] * (b[1] * d[2] - b[2] * d[1]) + a[1] * (b[2] * d[0] - b[0] * d[2]) + a[2] * (b[0] * d[1] - b[1] * d[0])) / 6;
    vol += v;
    const s = [0, 1, 2].map((j) => a[j] + b[j] + d[j]);
    for (let j = 0; j < 3; j++) c[j] += (v * s[j]) / 4;
    const m = (x: number, y: number) => (v / 20) * (a[x] * a[y] + b[x] * b[y] + d[x] * d[y] + s[x] * s[y]);
    [[0, 0], [1, 1], [2, 2], [0, 1], [0, 2], [1, 2]].forEach(([x, y], n) => (q[n] += m(x, y)));
  }
  if (Math.abs(vol) < 1e-15) return { mass: 0, com: ZERO, inertia: [0, 0, 0, 0, 0, 0] };
  const com = c.map((x) => x / vol), g = Math.sign(vol), V = Math.abs(vol);
  const cc = (x: number, y: number) => V * com[x] * com[y];
  const xx = g * q[0] - cc(0, 0), yy = g * q[1] - cc(1, 1), zz = g * q[2] - cc(2, 2);
  return { mass: V, com: com as unknown as Vec3, inertia: [yy + zz, xx + zz, xx + yy, -(g * q[3] - cc(0, 1)), -(g * q[4] - cc(0, 2)), -(g * q[5] - cc(1, 2))] };
}
export function prismTris(p: Poly, h: number): number[] {
  const ccw = area(p) < 0 ? [...p].reverse() : p, out: number[] = [], z = h / 2;
  for (const [a, b, c] of triangulate(ccw)) {
    out.push(ccw[a][0], ccw[a][1], z, ccw[b][0], ccw[b][1], z, ccw[c][0], ccw[c][1], z);
    out.push(ccw[a][0], ccw[a][1], -z, ccw[c][0], ccw[c][1], -z, ccw[b][0], ccw[b][1], -z);
  }
  ccw.forEach((a, i) => { const b = ccw[(i + 1) % ccw.length]; out.push(a[0], a[1], -z, b[0], b[1], -z, b[0], b[1], z, a[0], a[1], -z, b[0], b[1], z, a[0], a[1], z); });
  return out;
}

const diag = (x: number, y: number, z: number): Sym => [x, y, z, 0, 0, 0];
/** 密度為 1 時的重量（＝體積）、重心、慣量，以形狀自己的座標表示 */
export function unitProps(g: Geom, meshes: Meshes = {}): MassProps {
  switch (g.kind) {
    case 'box': { const [x, y, z] = g.size, m = x * y * z; return { mass: m, com: ZERO, inertia: diag((m * (y * y + z * z)) / 12, (m * (x * x + z * z)) / 12, (m * (x * x + y * y)) / 12) }; }
    case 'cyl': { const ri = g.ri ?? 0, m = Math.PI * (g.r ** 2 - ri ** 2) * g.h, s = g.r ** 2 + ri ** 2, t = (m * (3 * s + g.h ** 2)) / 12; return { mass: m, com: ZERO, inertia: diag(t, t, (m * s) / 2) }; }
    case 'sphere': { const m = (4 / 3) * Math.PI * g.r ** 3, i = 0.4 * m * g.r ** 2; return { mass: m, com: ZERO, inertia: diag(i, i, i) }; }
    case 'capsule': {
      const { r, h } = g, c = Math.PI * r * r * h, s = (4 / 3) * Math.PI * r ** 3;
      const t = c * (h * h / 12 + (r * r) / 4) + s * (0.4 * r * r + (h * h) / 4 + (3 * h * r) / 8);
      return { mass: c + s, com: ZERO, inertia: diag(t, t, (c * r * r) / 2 + 0.4 * s * r * r) };
    }
    case 'prism': return triProps(prismTris(g.poly, g.h), 1);
    case 'mesh': return meshes[g.mesh] ? triProps(meshes[g.mesh].tris, g.scale) : { mass: 0, com: ZERO, inertia: diag(0, 0, 0) };
  }
}
/** 一組形狀在總重 mass 下的重量分布 */
export function shapesProps(shapes: readonly Shape[], mass: number, meshes: Meshes = {}): MassProps {
  const list = shapes.filter((s) => s.solid && s.weight > 0).map((s) => {
    const u = moveProps(unitProps(s, meshes), s), k = s.weight;
    return { mass: u.mass * k, com: u.com, inertia: u.inertia.map((x) => x * k) as Sym };
  });
  const c = combine(list), k = c.mass > 0 ? mass / c.mass : 0;
  return { mass: c.mass > 0 ? mass : 0, com: c.com, inertia: c.inertia.map((x) => x * k) as Sym };
}
export const volume = (shapes: readonly Shape[], meshes: Meshes = {}) => shapes.reduce((v, s) => v + (s.solid ? unitProps(s, meshes).mass * s.weight : 0), 0);

/** 外框角點，用來算最低點與範圍 */
export function corners(s: Shape, meshes: Meshes = {}): Vec3[] {
  const b = (x: number, y: number, z: number): Vec3[] => [-1, 1].flatMap((i) => [-1, 1].flatMap((j) => [-1, 1].map((k): Vec3 => [i * x, j * y, k * z])));
  switch (s.kind) {
    case 'box': return b(s.size[0] / 2, s.size[1] / 2, s.size[2] / 2);
    case 'cyl': return Array.from({ length: 24 }, (_, i) => [Math.cos((i * Math.PI) / 12) * s.r, Math.sin((i * Math.PI) / 12) * s.r]).flatMap(([x, y]): Vec3[] => [[x, y, s.h / 2], [x, y, -s.h / 2]]);
    case 'sphere': return b(s.r, s.r, s.r).map((v) => v.map((x) => x / Math.sqrt(3)) as unknown as Vec3).concat([[s.r, 0, 0], [-s.r, 0, 0], [0, s.r, 0], [0, -s.r, 0], [0, 0, s.r], [0, 0, -s.r]]);
    case 'capsule': return corners({ ...s, kind: 'sphere', r: s.r }).flatMap((v): Vec3[] => [[v[0], v[1], v[2] + s.h / 2], [v[0], v[1], v[2] - s.h / 2]]);
    case 'prism': return s.poly.flatMap(([x, y]): Vec3[] => [[x, y, s.h / 2], [x, y, -s.h / 2]]);
    case 'mesh': return hullPoints(meshes[s.mesh]?.tris ?? new Float32Array(), s.scale);
  }
}
const hullCache = new WeakMap<Float32Array, Vec3[]>();
/** 各方向最遠的頂點；碰撞用這些點的凸包 */
export function hullPoints(t: Float32Array, k: number): Vec3[] {
  if (!hullCache.has(t)) {
    const keep = new Set<number>(), N = 300;
    for (let n = 0; n < N && t.length; n++) {
      const z = 1 - (2 * n + 1) / N, r = Math.sqrt(1 - z * z), a = n * 2.399963;
      const d = [r * Math.cos(a), r * Math.sin(a), z];
      let best = -Infinity, i = 0;
      for (let p = 0; p < t.length; p += 3) { const v = t[p] * d[0] + t[p + 1] * d[1] + t[p + 2] * d[2]; if (v > best) { best = v; i = p; } }
      keep.add(i);
    }
    const seen = new Map<string, Vec3>();
    for (const i of keep) seen.set([t[i], t[i + 1], t[i + 2]].join(), [t[i], t[i + 1], t[i + 2]]);
    hullCache.set(t, [...seen.values()]);
  }
  return hullCache.get(t)!.map((v) => [v[0] * k, v[1] * k, v[2] * k]);
}
export { at };
