/**
 * 3D 走線。兩端在同一個剛體上就在格點裡找繞過零件的路；跨過關節的線要能彎，畫成有餘長的曲線。
 * 座標都在剛體裡，動起來時跟著走。
 */
import type { Compiled } from './compile.ts';
import { splitPin } from './circuit.ts';
import type { Doc, ResolvedMap, Wire } from './doc.ts';
import { add, apply, inv, mul, rotate, scale, type Pose, type Vec3 } from './math.ts';
import { corners, type Shape } from './shapes.ts';

export interface End { body: string; p: Vec3; dir: Vec3 }
export interface Route { /** 同一剛體內的折線；null 代表用曲線 */ points: Vec3[] | null; a: End; b: End }
export function pinEnd(R: ResolvedMap, c: Compiled, t: string): End | null {
  const [id, n] = splitPin(t), w = c.where.get(id), p = R.get(id)?.pins.find((x) => x.name === n);
  return w && p ? { body: w.body, p: apply(w.pose, p.pos), dir: rotate(w.pose.rot, p.dir) } : null;
}
export const plainRoutes = (wires: readonly Wire[], R: ResolvedMap, c: Compiled): (Route | null)[] => wires.map((w) => { const a = pinEnd(R, c, w[0]), b = pinEnd(R, c, w[1]); return a && b ? { points: null, a, b } : null; });

const CELLS = 110;
function inside(s: Shape, v: Vec3, e: number, box: readonly [Vec3, Vec3]): boolean {
  switch (s.kind) {
    case 'box': return Math.abs(v[0]) < s.size[0] / 2 + e && Math.abs(v[1]) < s.size[1] / 2 + e && Math.abs(v[2]) < s.size[2] / 2 + e;
    case 'cyl': return Math.abs(v[2]) < s.h / 2 + e && Math.hypot(v[0], v[1]) < s.r + e;
    default: return v.every((x, i) => x > box[0][i] - e && x < box[1][i] + e);
  }
}
const bounds = (pts: readonly Vec3[]): [Vec3, Vec3] => [[0, 1, 2].map((i) => Math.min(...pts.map((p) => p[i]))) as unknown as Vec3, [0, 1, 2].map((i) => Math.max(...pts.map((p) => p[i]))) as unknown as Vec3];

export function routeAll(doc: Doc, R: ResolvedMap, c: Compiled): (Route | null)[] {
  const out = plainRoutes(doc.wires, R, c);
  const groups = new Map<string, number[]>();
  out.forEach((r, i) => { if (r && r.a.body === r.b.body) groups.set(r.a.body, [...(groups.get(r.a.body) ?? []), i]); });
  for (const [body, list] of groups) {
    const ends = list.flatMap((i) => [out[i]!.a.p, out[i]!.b.p]), [lo, hi] = bounds(ends);
    const span = Math.max(...hi.map((v, i) => v - lo[i])), pad = Math.max(0.02, span * 0.15), step = Math.max(0.0025, (span + 2 * pad) / CELLS), clear = Math.max(0.0012, step * 0.35);
    const O = lo.map((v) => v - pad), N = hi.map((v, i) => Math.ceil((v + pad - O[i]) / step) + 1), [nx, ny, nz] = N, dy = nx, dz = nx * ny, total = nx * ny * nz;
    const solid = new Uint8Array(total);
    const block = (s: Shape, pose: Pose) => {
      const local = corners(s, doc.meshes);
      if (!local.length) return;
      const own = bounds(local), w = bounds(local.map((v) => apply(pose, v))), back = inv(pose);
      const a = w[0].map((v, i) => Math.max(0, Math.ceil((v - clear - O[i]) / step))), z = w[1].map((v, i) => Math.min(N[i] - 1, Math.floor((v + clear - O[i]) / step)));
      for (let k = a[2]; k <= z[2]; k++) for (let j = a[1]; j <= z[1]; j++) for (let i = a[0]; i <= z[0]; i++) { const id = i + j * dy + k * dz; if (!solid[id] && inside(s, apply(back, [O[0] + i * step, O[1] + j * step, O[2] + k * step]), clear, own)) solid[id] = 1; }
    };
    for (const [id, w] of c.where) {
      const r = R.get(id)!;
      if (w.body === body) for (const s of r.shapes) if ((s.solid || s.look === 'plug') && (!s.moving || !w.out)) block(s, mul(w.pose, s));
    }
    const air = new Uint8Array(total).fill(1), used = new Uint8Array(total);
    for (let i = 0; i < total; i++) if (solid[i]) for (const o of [1, -1, dy, -dy, dz, -dz]) if (i + o >= 0 && i + o < total) air[i + o] = 0;
    const cost = new Float32Array(total), from = new Int32Array(total), stamp = new Int32Array(total), closed = new Int32Array(total), moves = [1, -1, dy, -dy, dz, -dz];
    let run = 0;
    /** 從端子沿接出方向走到第一個空格 */
    const escape = (e: End) => {
      for (let s = 1; s < 60; s++) {
        const q = add(e.p, scale(e.dir, s * step * 0.4)), k = q.map((v, i) => Math.round((v - O[i]) / step));
        if (k.some((v, i) => v < 1 || v > N[i] - 2)) return null;
        const id = k[0] + k[1] * dy + k[2] * dz;
        if (!solid[id]) return id;
      }
      return null;
    };
    const search = (start: number, goal: number): number[] | null => {
      run++;
      const gx = goal % nx, gy = Math.floor(goal / dy) % ny, gz = Math.floor(goal / dz);
      const h = (i: number) => Math.abs((i % nx) - gx) + Math.abs((Math.floor(i / dy) % ny) - gy) + Math.abs(Math.floor(i / dz) - gz);
      const heap: number[] = [], key: number[] = [];
      const push = (i: number, k: number) => { let n = heap.length; while (n > 0) { const p = (n - 1) >> 1; if (key[p] <= k) break; heap[n] = heap[p]; key[n] = key[p]; n = p; } heap[n] = i; key[n] = k; };
      const pop = () => { const top = heap[0], i = heap.pop()!, k = key.pop()!, m = heap.length; if (m) { let n = 0; for (;;) { let q = 2 * n + 1; if (q >= m) break; if (q + 1 < m && key[q + 1] < key[q]) q++; if (key[q] >= k) break; heap[n] = heap[q]; key[n] = key[q]; n = q; } heap[n] = i; key[n] = k; } return top; };
      cost[start] = 0; from[start] = -1; stamp[start] = run; push(start, h(start));
      while (heap.length) {
        const i = pop();
        if (i === goal) { const path: number[] = []; for (let k = i; k >= 0; k = from[k]) path.push(k); return path.reverse(); }
        if (closed[i] === run) continue;
        closed[i] = run;
        const x = i % nx, y = Math.floor(i / dy) % ny, z = Math.floor(i / dz), dir = from[i] < 0 ? 0 : i - from[i];
        for (const m of moves) {
          if ((m === 1 && x === nx - 1) || (m === -1 && x === 0) || (m === dy && y === ny - 1) || (m === -dy && y === 0) || (m === dz && z === nz - 1) || (m === -dz && z === 0)) continue;
          const j = i + m;
          if (solid[j] || closed[j] === run) continue;
          const k = cost[i] + 1 + 0.5 * air[j] + 2.5 * used[j] + (dir && dir !== m ? 2 : 0);
          if (stamp[j] !== run || k < cost[j]) { stamp[j] = run; cost[j] = k; from[j] = i; push(j, k + 1.15 * h(j)); }
        }
      }
      return null;
    };
    const dist = (i: number) => { const { a, b } = out[i]!; return Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1], a.p[2] - b.p[2]); };
    // 短的先走，長的再繞
    for (const n of [...list].sort((x, y) => dist(x) - dist(y))) {
      const r = out[n]!, a = escape(r.a), b = escape(r.b), path = a !== null && b !== null ? search(a, b) : null;
      if (!path) continue;
      for (const i of path) used[i] = Math.min(8, used[i] + 1);
      const spread = Math.min(0.0006, step * 0.2), off = [((n % 3) - 1) * spread, ((Math.floor(n / 3) % 3) - 1) * spread, ((Math.floor(n / 9) % 3) - 1) * spread];
      const at = (i: number): Vec3 => [O[0] + (i % nx) * step + off[0], O[1] + (Math.floor(i / dy) % ny) * step + off[1], O[2] + Math.floor(i / dz) * step + off[2]];
      const bend = path.filter((i, k) => k === 0 || k === path.length - 1 || i - path[k - 1] !== path[k + 1] - i).map(at);
      // 端子先直直接出來，再轉進格點
      const stub = (e: End, q: Vec3): Vec3 => { const t = Math.max(0, e.dir[0] * (q[0] - e.p[0]) + e.dir[1] * (q[1] - e.p[1]) + e.dir[2] * (q[2] - e.p[2])); return add(e.p, scale(e.dir, t)); };
      r.points = [r.a.p, stub(r.a, bend[0]), ...bend, stub(r.b, bend[bend.length - 1]), r.b.p];
    }
  }
  return out;
}
