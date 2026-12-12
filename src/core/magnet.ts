/**
 * 拖曳時的磁吸：用外框（世界座標、與軸平行的方盒）判斷。
 * 1. 找最近的一對「面對面」：另外兩個方向有重疊、距離在門檻內（含稍微插進去）就貼上。
 * 2. 貼上之後，另外兩個方向若跟目標的邊或中心差不到門檻，就對齊（圓柱沿軸放時，中心對齊就是同軸）。
 * 3. 吸完再看外框有沒有插進別的零件，有就回報，介面標紅。
 * 限制：外框對斜放或不規則外形是粗估，可能說貼著但實際有縫，或報重疊但其實沒碰到。
 */
import type { Vec3 } from './math.ts';

export interface Box { min: Vec3; max: Vec3 }
/** may：允許和拖曳中的零件重疊（例如它直接裝著的那顆、設計裡標成允許重疊的），仍可以當吸附對象 */
export interface Other { id: string; box: Box; may?: boolean }
export interface Snap {
  /** 吸完之後的位移 */
  t: Vec3;
  /** 吸到哪一顆；沒吸到是 null */
  target: string | null;
  /** 貼上的方向與哪一邊：例如 { axis: 2, side: 1 } 是坐在目標上面 */
  face: { axis: 0 | 1 | 2; side: 1 | -1 } | null;
  /** 另外兩個方向怎麼對齊 */
  align: ('min' | 'max' | 'center' | null)[];
  /** 吸完之後外框插進哪一顆（超過 eps） */
  overlap: string | null;
}

const shift = (b: Box, t: Vec3): Box => ({ min: [b.min[0] + t[0], b.min[1] + t[1], b.min[2] + t[2]], max: [b.max[0] + t[0], b.max[1] + t[1], b.max[2] + t[2]] });
const span = (a: Box, b: Box, k: number) => Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]);

/** 兩個外框在三個方向都插進去超過 eps 才算重疊 */
export function overlapOf(b: Box, others: readonly Other[], eps = 0.0005): string | null {
  for (const o of others) if (!o.may && [0, 1, 2].every((k) => span(b, o.box, k) > eps)) return o.id;
  return null;
}

export function magnet(moving: Box, t: Vec3, others: readonly Other[], thr: number, eps = 0.0005): Snap {
  const c = shift(moving, t);
  const cands: { o: Other; axis: 0 | 1 | 2; side: 1 | -1; d: number; area: number }[] = [];
  for (const o of others) {
    for (const axis of [2, 0, 1] as const) {
      const [j, k] = [0, 1, 2].filter((x) => x !== axis);
      // 另外兩個方向要真的有重疊，才算面對面
      if (span(c, o.box, j) <= eps || span(c, o.box, k) <= eps) continue;
      // side 1：坐在目標的 +axis 那一面；-1：在 -axis 那一面
      for (const side of [1, -1] as const) {
        const d = side === 1 ? o.box.max[axis] - c.min[axis] : o.box.min[axis] - c.max[axis];
        // 只吸「差一點碰到」或「插進去一點」；插得比門檻深的不算（例如整顆在裡面）
        if (Math.abs(d) > thr) continue;
        cands.push({ o, axis, side, d, area: span(c, o.box, j) * span(c, o.box, k) });
      }
    }
  }
  // 最近的優先；差不到 2 mm 時選接觸面積大的（板子上冒出 1 mm 的柱頭，仍貼在板子上）
  const dmin = Math.min(...cands.map((x) => Math.abs(x.d)));
  const best = cands.filter((x) => Math.abs(x.d) <= dmin + 0.002).sort((a, b) => b.area - a.area)[0] ?? null;
  if (!best) return { t, target: null, face: null, align: [null, null, null], overlap: overlapOf(c, others, eps) };
  const out: [number, number, number] = [t[0], t[1], t[2]], align: Snap['align'] = [null, null, null];
  out[best.axis] += best.d;
  for (const j of [0, 1, 2].filter((x) => x !== best.axis)) {
    const lo = best.o.box.min[j] - c.min[j], hi = best.o.box.max[j] - c.max[j], mid = (best.o.box.min[j] + best.o.box.max[j]) / 2 - (c.min[j] + c.max[j]) / 2;
    const pick = ([['center', mid], ['min', lo], ['max', hi]] as const).filter(([, d]) => Math.abs(d) <= thr).sort((a, b) => { const x = Math.abs(a[1]) - Math.abs(b[1]); return Math.abs(x) < 1e-9 ? 0 : x; })[0]; // 一樣近時中心優先
    if (pick) { out[j] += pick[1]; align[j] = pick[0]; }
  }
  return { t: out as unknown as Vec3, target: best.o.id, face: { axis: best.axis, side: best.side }, align, overlap: overlapOf(shift(moving, out), others, eps) };
}
