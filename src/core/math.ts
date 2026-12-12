/** 向量、四元數（w, x, y, z）與慣量張量。座標：x 前、y 左、z 上，單位公尺 */
export type Vec3 = readonly [number, number, number];
export type Quat = readonly [number, number, number, number];
export interface Pose { pos: Vec3; rot: Quat }
/** 對稱張量 [xx, yy, zz, xy, xz, yz] */
export type Sym = [number, number, number, number, number, number];
export interface MassProps { mass: number; com: Vec3; inertia: Sym }

export const ZERO: Vec3 = [0, 0, 0];
export const ID: Quat = [1, 0, 0, 0];
export const IDENTITY: Pose = { pos: ZERO, rot: ID };
export const DEG = Math.PI / 180;

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: Vec3): Vec3 => { const l = len(a); return l > 1e-12 ? scale(a, 1 / l) : [0, 0, 1]; };

export const qmul = (a: Quat, b: Quat): Quat => [
  a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
  a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
  a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
];
export const qinv = (q: Quat): Quat => [q[0], -q[1], -q[2], -q[3]];
export const qnorm = (q: Quat): Quat => { const l = Math.hypot(...q); return l > 1e-9 ? [q[0] / l, q[1] / l, q[2] / l, q[3] / l] : ID; };
export const axisAngle = (axis: Vec3, a: number): Quat => { const u = unit(axis), s = Math.sin(a / 2); return [Math.cos(a / 2), u[0] * s, u[1] * s, u[2] * s]; };
export const rotate = (q: Quat, v: Vec3): Vec3 => {
  const u: Vec3 = [q[1], q[2], q[3]], t = scale(cross(u, v), 2);
  return add(add(v, scale(t, q[0])), cross(u, t));
};
/** 把 z 軸轉到指定方向，轉動量最小 */
export function zTo(dir: Vec3): Quat {
  const d = unit(dir);
  if (d[2] < -0.999999) return [0, 1, 0, 0];
  return qnorm([1 + d[2], -d[1], d[0], 0]);
}

export const mul = (a: Pose, b: Pose): Pose => ({ pos: add(a.pos, rotate(a.rot, b.pos)), rot: qnorm(qmul(a.rot, b.rot)) });
export const inv = (a: Pose): Pose => { const r = qinv(a.rot); return { pos: scale(rotate(r, a.pos), -1), rot: r }; };
export const apply = (a: Pose, v: Vec3): Vec3 => add(a.pos, rotate(a.rot, v));
export const at = (x: number, y: number, z: number, rot: Quat = ID): Pose => ({ pos: [x, y, z], rot });
/** 對 xz 平面鏡射：位置 y 反號，方向 R′ = M R M 仍是正常的旋轉 */
export const mirrorY = (p: Pose): Pose => ({ pos: [p.pos[0], -p.pos[1], p.pos[2]], rot: [p.rot[0], -p.rot[1], p.rot[2], -p.rot[3]] });

/** 依序繞 x、y、z（固定軸）轉的角度，單位度；介面輸入用 */
export function toEuler(q: Quat): Vec3 {
  const [w, x, y, z] = q, s = 2 * (w * y - z * x);
  const b = Math.asin(Math.max(-1, Math.min(1, s)));
  // 萬向鎖（俯仰 ±90°）：滾轉歸零，偏航包回 ±180°
  if (Math.abs(s) > 0.999999) { let yaw = (-Math.sign(s) * 2 * Math.atan2(x, w)) / DEG; yaw = ((((yaw + 180) % 360) + 360) % 360) - 180; return [0, b / DEG, yaw]; }
  return [Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)) / DEG, b / DEG, Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)) / DEG];
}
export const fromEuler = (e: Vec3): Quat => qmul(axisAngle([0, 0, 1], e[2] * DEG), qmul(axisAngle([0, 1, 0], e[1] * DEG), axisAngle([1, 0, 0], e[0] * DEG)));

const toMat = (q: Quat) => [rotate(q, [1, 0, 0]), rotate(q, [0, 1, 0]), rotate(q, [0, 0, 1])];
/** R I Rᵀ */
export function turnInertia(I: Sym, q: Quat): Sym {
  const [cx, cy, cz] = toMat(q);
  const R = [0, 1, 2].map((i) => [cx[i], cy[i], cz[i]]);
  const S = [[I[0], I[3], I[4]], [I[3], I[1], I[5]], [I[4], I[5], I[2]]];
  const el = (i: number, j: number) => { let s = 0; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) s += R[i][a] * S[a][b] * R[j][b]; return s; };
  return [el(0, 0), el(1, 1), el(2, 2), el(0, 1), el(0, 2), el(1, 2)];
}
const steiner = (m: number, d: Vec3): Sym => [
  m * (d[1] * d[1] + d[2] * d[2]), m * (d[0] * d[0] + d[2] * d[2]), m * (d[0] * d[0] + d[1] * d[1]), -m * d[0] * d[1], -m * d[0] * d[2], -m * d[1] * d[2],
];
export const moveProps = (m: MassProps, p: Pose): MassProps => ({ mass: m.mass, com: apply(p, m.com), inertia: turnInertia(m.inertia, p.rot) });
/** 合併；慣量都以各自重心為準 */
export function combine(list: readonly MassProps[]): MassProps {
  const mass = list.reduce((s, p) => s + p.mass, 0);
  if (mass <= 0) return { mass: 0, com: ZERO, inertia: [0, 0, 0, 0, 0, 0] };
  const com = scale(list.reduce<Vec3>((s, p) => add(s, scale(p.com, p.mass)), ZERO), 1 / mass);
  const inertia: Sym = [0, 0, 0, 0, 0, 0];
  for (const p of list) { const k = steiner(p.mass, sub(p.com, com)); for (let i = 0; i < 6; i++) inertia[i] += p.inertia[i] + k[i]; }
  return { mass, com, inertia };
}

/** 分段線性內插，超出範圍取端點 */
export function lerpTable(xs: readonly number[], ys: readonly number[], x: number) {
  if (x <= xs[0]) return ys[0];
  for (let i = 1; i < xs.length; i++) if (x <= xs[i]) return ys[i - 1] + ((ys[i] - ys[i - 1]) * (x - xs[i - 1])) / (xs[i] - xs[i - 1]);
  return ys[ys.length - 1];
}
