/**
 * 測試場地：斜坡、台階、牆、障礙物。全部用 plate（板／方塊）做，最上層、固定在世界上（fixed: true），
 * 不屬於機器人本身（robotParts 會把沒有關節也沒有電子零件的獨立零件排除）。
 * 摩擦用材料表 MATERIALS 的值，這裡不另外編接觸參數。
 * 座標：x 往前、y 往左、z 往上，地面 z = 0；長度單位 m，角度用度。
 */
import { Maker, pose } from '../core/maker.ts';
import { MATERIALS } from '../core/materials.ts';
import { TYPES } from '../core/doc.ts';
import { apply, axisAngle, mul, type Pose, type Vec3 } from '../core/math.ts';

const DEG = Math.PI / 180;

/** 放置：(x, y) 是起點在地面上的位置，yaw 是往哪個方向（度，0 為 +x） */
export interface Place { x?: number; y?: number; yaw?: number }
interface Common extends Place {
  /** 零件編號的前綴，同一份文件裡不能重複 */
  id?: string;
  /** 材料（MATERIALS 的鍵），決定摩擦係數與外觀；預設合板 */
  material?: string;
}
export interface RampOptions extends Common {
  /** 坡面沿斜面的長度 m */
  length?: number;
  /** 寬 m */
  width?: number;
  /** 坡面板厚 m；起點有一道高 thick·cosθ 的小坎 */
  thick?: number;
  /** 高端下面的支撐塊沿水平方向的深度 m；0 不放 */
  support?: number;
}
export interface Ramp {
  ids: string[];
  deck: string;
  deg: number;
  /** 世界座標：坡面低端與高端的中心（坡面上緣） */
  low: Vec3;
  high: Vec3;
  /** 沿坡面距離 s（從低端上緣量起）、離坡面 lift 的位置，方向和坡面一致；用來把東西擺到坡上 */
  at(s: number, lift?: number, side?: number): Pose;
}
export interface Steps {
  ids: string[];
  /** 世界座標：每一級踏面前緣中心 */
  nosings: Vec3[];
  /** 最上一級踏面的高度 */
  top: number;
}

const PLATE = TYPES.plate.design;
/** plate 的尺寸上下限；超出會被 designOf 偷偷夾住，所以這裡直接報錯 */
function size(label: string, v: number, k: 'x' | 'y' | 'z') {
  const f = PLATE[k];
  if (!Number.isFinite(v) || v < f.min - 1e-12 || v > f.max + 1e-12) throw new Error(`${label} ${v} m 超出板件範圍 ${f.min}–${f.max} m`);
  return v;
}
function material(name: string) {
  if (!MATERIALS[name]) throw new Error(`沒有「${name}」這種材料`);
  return name;
}
const used = (m: Maker, id: string) => { if (m.doc.parts.some((p) => p.id === id)) throw new Error(`零件編號 ${id} 已經用過了`); return id; };
const base = (o: Place): Pose => pose(o.x ?? 0, o.y ?? 0, 0, axisAngle([0, 0, 1], (o.yaw ?? 0) * DEG));
/** 加一塊固定在世界上的板；box 是 [長, 寬, 高]，c 是中心在場地座標的位置與方向 */
function block(m: Maker, id: string, name: string, mat: string, box: Vec3, where: Pose, c: Pose) {
  const [x, y, z] = box;
  return m.add(used(m, id), 'plate', { name, material: mat, fixed: true, design: { x: size(`${name}長`, x, 'x'), y: size(`${name}寬`, y, 'y'), z: size(`${name}高`, z, 'z') }, world: mul(where, c) });
}

/**
 * 斜坡：一片傾斜的板，低端下緣貼在地面上，高端底下放一塊支撐塊（站在地上、頂端碰到坡面下緣）。
 * 往 yaw 方向往上爬。坡角 deg 是坡面與地面的夾角。
 */
export function ramp(m: Maker, deg: number, o: RampOptions = {}): Ramp {
  const L = o.length ?? 1, W = o.width ?? 0.4, t = o.thick ?? 0.012, id = o.id ?? 'ramp', mat = material(o.material ?? 'plywood');
  if (!(deg > 0 && deg < 60)) throw new Error(`坡角 ${deg}° 要在 0–60° 之間`);
  const a = deg * DEG, c = Math.cos(a), s = Math.sin(a), where = base(o);
  // 板繞 y 轉 -a，+x 就往上；中心位置讓低端下緣落在場地原點
  const deck = block(m, `${id}_deck`, '坡面', mat, [L, W, t], where, pose((L / 2) * c - (t / 2) * s, 0, (L / 2) * s + (t / 2) * c, axisAngle([0, 1, 0], -a)));
  const ids = [deck];
  const sup = o.support ?? Math.min(0.05, (L * c) / 4);
  if (sup > 0) {
    if (sup >= L * c) throw new Error('支撐塊比坡的水平長度還深');
    // 支撐塊頂面在它靠低端那一側碰到坡面下緣：高度 = (L·cosθ − 深度)·tanθ
    const h = (L * c - sup) * Math.tan(a);
    ids.push(block(m, `${id}_post`, '坡道支撐', mat, [sup, W, h], where, pose(L * c - sup / 2, 0, h / 2)));
  }
  const surf = (u: number): Vec3 => [u * c - t * s, 0, u * s + t * c];
  const tilt = axisAngle([0, 1, 0], -a);
  return {
    ids, deck, deg, low: apply(where, surf(0)), high: apply(where, surf(L)),
    at: (u, lift = 0, side = 0) => mul(where, { pos: [u * c - (t + lift) * s, side, u * s + (t + lift) * c], rot: tilt }),
  };
}

export interface StepsOptions extends Common {
  /** 級深（踏面前後長）m */
  depth?: number;
  /** 寬 m */
  width?: number;
  /** 最上一級的踏面深度（平台）m；不給就等於級深 */
  landing?: number;
}
/**
 * 台階：n 級，每級高 h。每一級是一整塊從地面砌上去的實心方塊（像混凝土樓梯），
 * 互相緊貼、都站在地上，不會懸空。往 yaw 方向往上爬，第一級的前緣在 (x, y)。
 */
export function steps(m: Maker, h: number, n: number, o: StepsOptions = {}): Steps {
  const D = o.depth ?? 0.25, W = o.width ?? 0.6, id = o.id ?? 'steps', mat = material(o.material ?? 'plywood'), where = base(o);
  if (!Number.isInteger(n) || n < 1 || n > 50) throw new Error(`級數 ${n} 要是 1–50 的整數`);
  const ids: string[] = [], nosings: Vec3[] = [];
  let x0 = 0;
  for (let i = 1; i <= n; i++) {
    const d = i === n ? o.landing ?? D : D, z = i * h;
    ids.push(block(m, `${id}_${i}`, `第 ${i} 級`, mat, [d, W, z], where, pose(x0 + d / 2, 0, z / 2)));
    nosings.push(apply(where, [x0, 0, z]));
    x0 += d;
  }
  return { ids, nosings, top: n * h };
}

export interface WallOptions { id?: string; material?: string; height?: number; thick?: number }
/** 牆：從 a 到 b（地面上的兩點），站在地上 */
export function wall(m: Maker, a: [number, number], b: [number, number], o: WallOptions = {}) {
  const H = o.height ?? 0.3, T = o.thick ?? 0.018, dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
  const id = o.id ?? `wall${m.doc.parts.length}`, yaw = Math.atan2(dy, dx);
  return block(m, id, '牆', material(o.material ?? 'plywood'), [L, T, H], pose(0, 0, 0), pose((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, H / 2, axisAngle([0, 0, 1], yaw)));
}
export interface ObstacleOptions extends Place { id?: string; material?: string }
/** 方塊障礙物：[長, 寬, 高]，底面中心在 (x, y)，站在地上 */
export function obstacle(m: Maker, box: Vec3, o: ObstacleOptions = {}) {
  return block(m, o.id ?? `obstacle${m.doc.parts.length}`, '障礙物', material(o.material ?? 'plywood'), box, base(o), pose(0, 0, box[2] / 2));
}

export interface ArenaOptions { /** 場地長寬 m */ size?: [number, number]; deg?: number; stepHeight?: number; stepCount?: number; material?: string }
/**
 * 簡單場地：四面圍牆，中間一條斜坡、旁邊一組台階、幾個高低不同的障礙物。
 * 原點在場地中央，機器人從 (−長/2 + 0.3, 0) 附近出發往 +x 走。
 */
export function arena(m: Maker, o: ArenaOptions = {}) {
  const [X, Y] = o.size ?? [4, 3], mat = o.material ?? 'plywood', hx = X / 2, hy = Y / 2, T = 0.018;
  const walls = [
    wall(m, [-hx, -hy - T / 2], [hx, -hy - T / 2], { id: 'arena_wall_s', material: mat, thick: T }),
    wall(m, [-hx, hy + T / 2], [hx, hy + T / 2], { id: 'arena_wall_n', material: mat, thick: T }),
    wall(m, [-hx - T / 2, -hy - T], [-hx - T / 2, hy + T], { id: 'arena_wall_w', material: mat, thick: T }),
    wall(m, [hx + T / 2, -hy - T], [hx + T / 2, hy + T], { id: 'arena_wall_e', material: mat, thick: T }),
  ];
  const r = ramp(m, o.deg ?? 10, { id: 'arena_ramp', x: -0.6, y: -hy / 2, length: 1.2, width: 0.6, material: mat });
  const s = steps(m, o.stepHeight ?? 0.03, o.stepCount ?? 3, { id: 'arena_steps', x: -0.4, y: hy / 2, depth: 0.25, width: 0.8, material: mat });
  const obstacles = [
    obstacle(m, [0.05, 0.4, 0.01], { id: 'arena_bump', x: -1.2, y: 0, material: mat }),
    obstacle(m, [0.1, 0.1, 0.1], { id: 'arena_box1', x: 1.2, y: 0.3, material: mat }),
    obstacle(m, [0.1, 0.2, 0.05], { id: 'arena_box2', x: 1.4, y: -0.4, yaw: 30, material: mat }),
  ];
  return { walls, ramp: r, steps: s, obstacles, ids: [...walls, ...r.ids, ...s.ids, ...obstacles] };
}
