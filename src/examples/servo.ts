/** STS3215 伺服加 U 形支架的組法，手臂和人形共用 */
import { Maker, pose } from '../core/maker.ts';
import { cross, type Quat, type Vec3 } from '../core/math.ts';
import { autoWire } from '../core/autowire.ts';
import { placeAll, resolveAll } from '../core/doc.ts';

/** 殼尾端到輸出軸、輸出盤高、副盤高 */
export const BACK = 0.03513, HORN = 0.0191, IDLER = -0.0186, T = 0.002;
/** 由零件的 x、z 軸方向算姿態（方向只用座標軸） */
export function basis(x: Vec3, z: Vec3): Quat {
  const y = cross(z, x), m = [[x[0], y[0], z[0]], [x[1], y[1], z[1]], [x[2], y[2], z[2]]], t = m[0][0] + m[1][1] + m[2][2];
  if (t > 0) { const s = Math.sqrt(t + 1) * 2; return [s / 4, (m[2][1] - m[1][2]) / s, (m[0][2] - m[2][0]) / s, (m[1][0] - m[0][1]) / s]; }
  const i = m[0][0] >= m[1][1] && m[0][0] >= m[2][2] ? 0 : m[1][1] >= m[2][2] ? 1 : 2, j = (i + 1) % 3, k = (i + 2) % 3, s = Math.sqrt(1 + m[i][i] - m[j][j] - m[k][k]) * 2, q = [(m[k][j] - m[j][k]) / s, 0, 0, 0];
  q[i + 1] = s / 4; q[j + 1] = (m[j][i] + m[i][j]) / s; q[k + 1] = (m[k][i] + m[i][k]) / s;
  return q as unknown as Quat;
}
const X: Vec3 = [1, 0, 0], Y: Vec3 = [0, 1, 0];
export interface Joint { id: string; name: string; n: number; lo?: number; hi?: number }
/**
 * 伺服：p 是輸出中心的世界位置，out 是軸線離開殼尾端的方向，axis 是轉軸
 */
export const servo = (m: Maker, j: Joint, on: [string, string], p: Vec3, out: Vec3, axis: Vec3) =>
  m.add(j.id, 'sts3215', { name: j.name, on, world: pose(...p, basis(out, axis)), design: { id: j.n, lo: ((j.lo ?? -90) * Math.PI) / 180, hi: ((j.hi ?? 90) * Math.PI) / 180 } });
/** U 形支架兩耳夾住輸出盤和副盤，底片在 dir 方向、離軸 drop */
export function yoke(m: Maker, id: string, name: string, joint: string, p: Vec3, dir: Vec3, axis: Vec3, drop: number, w = 0.02) {
  const mid = (HORN + IDLER) / 2, o = p.map((v, i) => v + dir[i] * (drop + T) + axis[i] * mid) as unknown as Vec3, up = dir.map((v) => -v) as unknown as Vec3;
  return m.add(id, 'channel', { name, on: [joint, 'axis'], world: pose(...o, basis(cross(axis, up), up)), design: { x: w, y: HORN - IDLER, z: drop + T + w / 2, t: T } });
}
export { X, Y };
export function finish(m: Maker) { const R = resolveAll(m.doc), a = autoWire(m.doc, R, placeAll(m.doc, R)); if (a.short.length) throw new Error(a.short.join()); m.doc.wires.push(...a.wires); return m.doc; }
