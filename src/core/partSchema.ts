/**
 * 資料化的零件定義（料件工坊）。
 *
 * 程式裡的零件型號（PartType）有一個 build() 函式，只能寫在程式碼裡。這裡定義一種純資料、可以存成 JSON 的格式
 * （PartSpecJson），由使用者在前端建立、匯入或請 AI 起草，再用 compilePart() 轉成一般的 PartType，
 * compile.ts、sim.ts、circuit.ts 都不用改。
 *
 * 數字欄位可以是數值，也可以是一段只含四則運算的算式，引用尺寸欄位（d.x）或規格數值（s.ratio），
 * 例如 "d.h / 2"、"s.rotorInertia * s.ratio ^ 2"。算式由這裡自己的小解析器計算，不使用 eval。
 *
 * 長度一律公尺、角度弧度、質量公斤；規格數值的單位寫在每一筆上，已知的欄位會檢查單位。
 */
import { at, axisAngle, qnorm, type Quat, type Vec3 } from './math.ts';
import { ASSUME, type Grade, type Param, type Tol } from './param.ts';
import { polyProblem, type Geom, type MeshData, type Meshes, type Poly, type Shape } from './shapes.ts';
import { FACE, type Built, type Context, type DeviceKind, type Field, type Frame, type Frames, type Group, type JointDef, type PartType, type Pin, type Price } from './types.ts';
import { machine, machinedShapes, type Feature } from './features.ts';
import { MATERIALS } from './materials.ts';

export const PART_FORMAT = 'robotbench-part' as const;
export const PART_VERSION = 1 as const;

// ─────────────────────────────── 格式

/** 數值，或引用 d.欄位、s.規格 的算式 */
export type Num = number | string;
export type V3 = [Num, Num, Num];
export type FaceName = keyof typeof FACE;
/** 四元數 [w, x, y, z]，或六個面的名稱（z 朝外） */
export type RotJson = [Num, Num, Num, Num] | FaceName;
/** 規格數值；value 為 null 代表「待補」，存檔前一定要填 */
export interface ParamJson { label: string; value: number | null; unit: string; grade: Grade; source: string; date: string; tol?: Tol; critical?: boolean; note?: string }
interface Placement { pos?: V3; rot?: RotJson; look?: string; solid?: boolean; visible?: boolean; weight?: Num; moving?: boolean }
export type ShapeJson = Placement & (
  | { kind: 'box'; size: V3 }
  | { kind: 'cyl'; r: Num; h: Num; ri?: Num }
  | { kind: 'sphere'; r: Num }
  | { kind: 'capsule'; r: Num; h: Num }
  /** 自由輪廓：多邊形沿 z 拉伸 */
  | { kind: 'prism'; poly: [Num, Num][]; h: Num }
  /** 加工板：輪廓加上孔、槽、凹槽、倒角（features.ts 的格式，長度 m） */
  | { kind: 'machined'; poly: [number, number][]; h: Num; features: Feature[]; seg?: number; steps?: number }
  /** 匯入的模型；mesh 是 meshes 裡的名稱 */
  | { kind: 'mesh'; mesh: string; scale: Num }
);
export interface FrameJson { label: string; pos: V3; rot?: RotJson; moving?: boolean; shaft?: boolean }
export interface JointJson { type: 'hinge' | 'slide' | 'ball'; pos?: V3; axis?: V3; range?: [Num, Num] | null; friction?: Num; damping?: Num; stiffness?: Num; rest?: Num; armature?: Num }
export type PinRoleName = Pin['role'];
export interface PinJson {
  name: string; label?: string; color?: string; pos: V3; dir: V3; hole?: Num;
  role: PinRoleName;
  /** supply */ min?: Num; max?: Num;
  /** in：板上上下拉 */ pull?: 'up' | 'down';
  /** source、out */ volts?: Num; typical?: Num; needs?: boolean;
  /** gpio */ io?: number; input?: boolean;
  /** out、io */ ref?: string;
  /** high、low */ ch?: number;
  /** nc */ why?: string;
}
export interface Origin { kind: 'manual' | 'export' | 'import' | 'ai'; at: string; from?: string; note?: string }
export interface PartSpecJson {
  format: typeof PART_FORMAT;
  version: typeof PART_VERSION;
  /** 型號鍵，一律 u_ 開頭，和程式內建的型號分開 */
  id: string;
  name: string;
  group: Group;
  model?: string;
  desc: string;
  limits?: string;
  device?: DeviceKind;
  /** 重量由材料密度 × 體積算；不給就要在 spec 寫 mass */
  material?: string;
  design?: Record<string, Field>;
  spec: Record<string, ParamJson>;
  shapes: ShapeJson[];
  frames: Record<string, FrameJson>;
  /** 預設接觸面；z 指向零件內部 */
  mate: { pos: V3; rot?: RotJson };
  joint?: JointJson;
  pins?: PinJson[];
  price?: Price | null;
  /** 內嵌的模型：Float32 小端序、每 9 個數一個三角形（m），base64 */
  meshes?: Record<string, { name: string; tris: string }>;
  origin?: Origin;
}

export const GROUPS: readonly Group[] = ['結構', '關節', '馬達', '引擎與傳動', '輪子', '電源', '控制與感測'];
/** 資料化零件可以用的 device。引擎、ESP32 的行為依程式內建的型號查，不能用資料定義 */
export const DATA_DEVICES: readonly DeviceKind[] = ['battery', 'regulator', 'driver', 'shifter', 'imu', 'dcmotor', 'pwmServo', 'busServo', 'busAdapter', 'sonar', 'switch', 'gearbox', 'brake', 'stepper', 'stepDriver', 'bldc', 'esc'];
export const LOOKS = ['material', 'alu', 'steel', 'silver', 'brass', 'plate', 'printed', 'tan', 'black', 'chip', 'white', 'red', 'orange', 'pcb', 'pcbBlack', 'plug', 'gold'] as const;
const ROLES: readonly PinRoleName[] = ['gnd', 'supply', 'source', 'gpio', 'in', 'out', 'io', 'bridge', 'motor', 'high', 'low', 'bus', 'nc'];

/** 每種 device 模擬與電路檢查一定會讀的規格（名稱、單位） */
export const DEVICE_SPEC: Record<string, Record<string, string>> = {
  dcmotor: { volts: 'V', noLoadSpeed: 'rad/s', noLoadCurrent: 'A', stallCurrent: 'A', torquePerAmp: 'N·m/A', friction: 'N·m', continuous: 'N·m', rwh: 'K/W', rha: 'K/W', tauW: 's', tauH: 's', tmax: '°C' },
  pwmServo: { volts: 'V', noLoadSpeed: 'rad/s', noLoadCurrent: 'A', stallCurrent: 'A', torquePerAmp: 'N·m/A', friction: 'N·m', armature: 'kg·m²', full: 'rad', usPerRad: 'µs/rad', rwh: 'K/W', rha: 'K/W', tauW: 's', tauH: 's', tmax: '°C' },
  busServo: { volts: 'V', noLoadSpeed: 'rad/s', noLoadCurrent: 'A', stallCurrent: 'A', torquePerAmp: 'N·m/A', friction: 'N·m', armature: 'kg·m²', full: 'rad', rwh: 'K/W', rha: 'K/W', tauW: 's', tauH: 's', tmax: '°C' },
  battery: { voltage: 'V', full: 'V', resistance: 'Ω', capacity: 'Ah', usable: '', maxCurrent: 'A', cth: 'J/K', rth: 'K/W', tmax: '°C' },
  regulator: { out: 'V', maxCurrent: 'A', minIn: 'V', efficiency: '' },
  driver: { resistance: 'Ω', continuous: 'A', peak: 'A', rth: 'K/W', tau: 's', tshut: '°C', treset: '°C' },
  imu: { gyroNoise: 'dps/√Hz', gyroBias: 'dps', accelNoise: 'g/√Hz', accelBias: 'g', mountAngle: 'rad' },
  sonar: { range: 'm', min: 'm', noise: 'm', angle: 'rad' },
  switch: { force: 'N' },
  brake: { brake: 'N·m', brakeTime: 's' },
  gearbox: { r1: ':1', r2: ':1', r3: ':1', r4: ':1', r5: ':1', r6: ':1', rev: ':1', auto: 'rad/s', capacity: 'N·m', clutchTime: 's', shiftTime: 's', efficiency: '' },
  stepper: { steps: 'step/rev', rated: 'A', resistance: 'Ω', inductance: 'H', holding: 'N·m', rotorInertia: 'kg·m²', rwh: 'K/W', rha: 'K/W', tauW: 's', tauH: 's', tmax: '°C' },
  stepDriver: { minV: 'V', maxV: 'V', maxCurrent: 'A', rds: 'Ω', rth: 'K/W', tau: 's', tshut: '°C' },
  bldc: { kv: 'rpm/V', resistance: 'Ω', noLoadCurrent: 'A', polePairs: '', rotorInertia: 'kg·m²', rwh: 'K/W', rha: 'K/W', tauW: 's', tauH: 's', tmax: '°C' },
  esc: { continuous: 'A', ron: 'Ω', rth: 'K/W', tau: 's', tshut: '°C' },
  shifter: {}, busAdapter: {},
};
/** 不分 device，固定意義的規格單位 */
export const COMMON_UNITS: Record<string, string> = { mass: 'kg', cpr: 'count/rev', stallTorque: 'N·m', power: 'W', logicMin: 'V', logicMax: 'V', encMin: 'V', encMax: 'V', ratio: ':1', rotorInertia: 'kg·m²', idle: 'A', minV: 'V', maxV: 'V', maxIn: 'V', radius: 'm', width: 'm', alpha: '1/K' };
/** 每種 device 電路檢查會用名稱找的腳位：[名稱, 角色] */
export const DEVICE_PINS: Record<string, [string, PinRoleName][]> = {
  /** 編碼器的 VCC、GND、A、B 可以沒有（沒有編碼器的馬達）；有的話要一起有 */
  dcmotor: [['M1', 'motor'], ['M2', 'motor']],
  pwmServo: [['SIG', 'in']], busServo: [['DATA', 'bus']],
  battery: [['+', 'source'], ['-', 'gnd']],
  driver: [['VIN', 'supply'], ['GND', 'gnd'], ['VDD', 'supply'], ['INA', 'in'], ['INB', 'in'], ['PWM', 'in'], ['OUTA', 'bridge'], ['OUTB', 'bridge']],
  imu: [['VIN', 'supply'], ['GND', 'gnd'], ['SDA', 'io'], ['SCL', 'io']],
  shifter: [['LV', 'supply'], ['HV', 'supply']],
  busAdapter: [['TX', 'in'], ['RX', 'out'], ['DATA', 'bus'], ['VIN', 'supply'], ['SV', 'source']],
  sonar: [['TRIG', 'in'], ['ECHO', 'out']], switch: [['COM', 'gnd'], ['NO', 'out']],
  gearbox: [['CLT', 'in'], ['SEL', 'in']], brake: [['BRK', 'in']], regulator: [],
};
/** 這些 device 需要有供電腳和接地腳 */
const POWERED = new Set(['pwmServo', 'busServo', 'regulator', 'driver', 'imu', 'sonar', 'gearbox', 'brake', 'busAdapter']);
/** 這些 device 需要一個轉動關節 */
const ACTUATED = new Set(['dcmotor', 'pwmServo', 'busServo', 'brake']);

// ─────────────────────────────── 單位換算

/** 單位別名 → [標準單位, 倍率]；只收常見寫法 */
const UNIT_ALIAS: Record<string, [string, number]> = {
  v: ['V', 1], mv: ['V', 1e-3], a: ['A', 1], ma: ['A', 1e-3], ah: ['Ah', 1], mah: ['Ah', 1e-3], w: ['W', 1], kw: ['W', 1e3],
  'rad/s': ['rad/s', 1], rpm: ['rad/s', Math.PI / 30], 'r/min': ['rad/s', Math.PI / 30], 'deg/s': ['rad/s', Math.PI / 180], '°/s': ['rad/s', Math.PI / 180],
  'n·m': ['N·m', 1], 'n.m': ['N·m', 1], nm: ['N·m', 1], 'n m': ['N·m', 1], 'mn·m': ['N·m', 1e-3], 'mnm': ['N·m', 1e-3], 'kg·cm': ['N·m', 0.0980665], 'kgf·cm': ['N·m', 0.0980665], 'kg.cm': ['N·m', 0.0980665], kgcm: ['N·m', 0.0980665], 'kgf.cm': ['N·m', 0.0980665], 'oz·in': ['N·m', 0.00706155], 'oz-in': ['N·m', 0.00706155], 'ozin': ['N·m', 0.00706155],
  'n·m/a': ['N·m/A', 1], 'nm/a': ['N·m/A', 1],
  kg: ['kg', 1], g: ['kg', 1e-3], lb: ['kg', 0.45359237],
  m: ['m', 1], mm: ['m', 1e-3], cm: ['m', 1e-2], in: ['m', 0.0254],
  rad: ['rad', 1], deg: ['rad', Math.PI / 180], '°': ['rad', Math.PI / 180],
  'ω': ['Ω', 1], 'Ω': ['Ω', 1], ohm: ['Ω', 1], 'mω': ['Ω', 1e-3], 'mΩ': ['Ω', 1e-3], mohm: ['Ω', 1e-3],
  s: ['s', 1], ms: ['s', 1e-3], 'µs/rad': ['µs/rad', 1], 'us/rad': ['µs/rad', 1],
  '°c': ['°C', 1], c: ['°C', 1], 'k/w': ['K/W', 1], 'j/k': ['J/K', 1], n: ['N', 1], gf: ['N', 0.00980665],
  'kg·m²': ['kg·m²', 1], 'kg·m2': ['kg·m²', 1], 'g·cm²': ['kg·m²', 1e-7], 'g·cm2': ['kg·m²', 1e-7], 'gcm2': ['kg·m²', 1e-7], 'g.cm2': ['kg·m²', 1e-7],
  ':1': [':1', 1], '': ['', 1], '%': ['', 0.01],
};
/** 把數值換成想要的單位；換不了回傳 null */
export function convertUnit(value: number, from: string, want: string): number | null {
  if (from === want) return value;
  const k = (u: string) => UNIT_ALIAS[u] ?? UNIT_ALIAS[u.toLowerCase().replace(/\s+/g, '').replace('*', '·')] ?? null;
  const a = k(from), b = k(want);
  if (!a || !b || a[0] !== b[0]) return null;
  return (value * a[1]) / b[1];
}
/** 已知欄位應有的單位；不知道回傳 undefined */
export const expectedUnit = (device: string | undefined, key: string): string | undefined => (device && DEVICE_SPEC[device]?.[key]) ?? COMMON_UNITS[key];

// ─────────────────────────────── 算式

type Expr = (d: Record<string, number>, s: Record<string, number>) => number;
const FUNCS: Record<string, (...a: number[]) => number> = { min: Math.min, max: Math.max, abs: Math.abs, sqrt: Math.sqrt, sin: Math.sin, cos: Math.cos, tan: Math.tan, atan2: Math.atan2, round: Math.round };
export interface ParsedExpr { fn: Expr; refs: { d: string[]; s: string[] } }
const exprCache = new Map<string, ParsedExpr | string>();
/** 解析算式；錯誤回傳說明文字 */
export function parseExpr(src: string): ParsedExpr | string {
  const hit = exprCache.get(src);
  if (hit) return hit;
  const out = parseUncached(src);
  if (exprCache.size > 2000) exprCache.clear();
  exprCache.set(src, out);
  return out;
}
function parseUncached(src: string): ParsedExpr | string {
  if (src.length > 400) return '算式太長（最多 400 字）';
  const toks = src.match(/\s*(?:(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|([ds]\.[A-Za-z_]\w*)|([A-Za-z_]\w*)|(\*\*|[-+*/^(),]))/gy);
  if (!toks || toks.join('').length !== src.length) return `算式「${src}」有看不懂的字`;
  const list = toks.map((t) => t.trim());
  const refs = { d: new Set<string>(), s: new Set<string>() };
  let i = 0;
  const peek = () => list[i], next = () => list[i++];
  const fail = (m: string): never => { throw new Error(m); };
  const prim = (): Expr => {
    const t = next();
    if (t === undefined) return fail('算式不完整');
    if (t === '(') { const e = sum(); if (next() !== ')') fail('括號沒有閉合'); return e; }
    if (t === '-') { const e = power(); return (d, s) => -e(d, s); }
    if (t === '+') return power();
    if (/^[\d.]/.test(t)) { const v = +t; if (!Number.isFinite(v)) fail(`數字「${t}」不正確`); return () => v; }
    if (/^d\./.test(t)) { const k = t.slice(2); refs.d.add(k); return (d) => d[k]; }
    if (/^s\./.test(t)) { const k = t.slice(2); refs.s.add(k); return (_, s) => s[k]; }
    if (t === 'pi') return () => Math.PI;
    if (Object.hasOwn(FUNCS, t)) {
      if (next() !== '(') fail(`${t} 後面要接括號`);
      const args: Expr[] = [sum()];
      while (peek() === ',') { next(); args.push(sum()); }
      if (next() !== ')') fail('括號沒有閉合');
      const f = FUNCS[t];
      return (d, s) => f(...args.map((a) => a(d, s)));
    }
    return fail(`不認得「${t}」：要寫 d.欄位 或 s.規格`);
  };
  const power = (): Expr => { const a = prim(); if (peek() === '^' || peek() === '**') { next(); const b = power(); return (d, s) => a(d, s) ** b(d, s); } return a; };
  const product = (): Expr => {
    let a = power();
    while (peek() === '*' || peek() === '/') { const op = next(), l = a, r = power(); a = op === '*' ? (d, s) => l(d, s) * r(d, s) : (d, s) => l(d, s) / r(d, s); }
    return a;
  };
  const sum = (): Expr => {
    let a = product();
    while (peek() === '+' || peek() === '-') { const op = next(), l = a, r = product(); a = op === '+' ? (d, s) => l(d, s) + r(d, s) : (d, s) => l(d, s) - r(d, s); }
    return a;
  };
  try {
    const fn = sum();
    if (i < list.length) return `算式「${src}」多了「${list[i]}」`;
    return { fn, refs: { d: [...refs.d], s: [...refs.s] } };
  } catch (e) { return `算式「${src}」：${(e as Error).message}`; }
}
/** 算出數值；算式錯誤或結果不是有限數時丟出錯誤 */
export function evalNum(v: Num, d: Record<string, number>, s: Record<string, number>): number {
  if (typeof v === 'number') return v;
  const p = parseExpr(v);
  if (typeof p === 'string') throw new Error(p);
  const x = p.fn(d, s);
  if (!Number.isFinite(x)) throw new Error(`算式「${v}」算出來不是有限的數`);
  return x;
}

// ─────────────────────────────── 模型資料

const b64 = (a: Float32Array) => { const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };
const unb64 = (s: string) => { const u = Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0)); return new Float32Array(u.buffer, 0, Math.floor(u.length / 4)); };
export const encodeTris = b64;
export const decodeTris = unb64;
/** 零件內嵌模型在 doc.meshes 裡的名稱 */
export const meshKeyOf = (id: string, mesh: string) => `forge_${id}_${mesh}`;
/** 放進機器人時要一起放進 doc.meshes 的模型 */
export function partMeshes(p: Pick<PartSpecJson, 'id' | 'meshes'>): Meshes {
  return Object.fromEntries(Object.entries(p.meshes ?? {}).map(([k, m]): [string, MeshData] => [meshKeyOf(p.id, k), { name: m.name, tris: unb64(m.tris) }]));
}

// ─────────────────────────────── 轉成 PartType

const rotOf = (r: RotJson | undefined, d: Record<string, number>, s: Record<string, number>): Quat => {
  if (r === undefined) return [1, 0, 0, 0];
  if (typeof r === 'string') return FACE[r];
  return qnorm(r.map((x) => evalNum(x, d, s)) as unknown as Quat);
};
const v3 = (v: V3 | undefined, d: Record<string, number>, s: Record<string, number>, dflt: Vec3 = [0, 0, 0]): Vec3 => (v ? [evalNum(v[0], d, s), evalNum(v[1], d, s), evalNum(v[2], d, s)] : dflt);

/** 規格的數值；待補（null）在預覽時當 0 */
export const specValue = (p: ParamJson) => p.value ?? 0;
/** 轉成程式用的規格；待補的值換成 0，只供預覽 */
export const toParam = (p: ParamJson): Param => ({ label: p.label, value: specValue(p), unit: p.unit, grade: p.grade, source: p.source, date: p.date, ...(p.tol ? { tol: p.tol } : {}), ...(p.critical ? { critical: true } : {}), ...(p.note ? { note: p.note } : {}) });

function buildShapes(list: readonly ShapeJson[], c: Context, id: string): Shape[] {
  const { d, s } = c;
  return list.flatMap((j): Shape[] => {
    const look = !j.look || j.look === 'material' ? c.look : j.look;
    const base = { pos: v3(j.pos, d, s), rot: rotOf(j.rot, d, s), look, solid: j.solid ?? true, visible: j.visible ?? true, weight: j.weight === undefined ? 1 : evalNum(j.weight, d, s), moving: j.moving ?? false };
    const n = (x: Num) => evalNum(x, d, s);
    let g: Geom;
    switch (j.kind) {
      case 'box': g = { kind: 'box', size: v3(j.size, d, s) }; break;
      case 'cyl': g = { kind: 'cyl', r: n(j.r), h: n(j.h), ...(j.ri !== undefined && n(j.ri) > 0 ? { ri: n(j.ri) } : {}) }; break;
      case 'sphere': g = { kind: 'sphere', r: n(j.r) }; break;
      case 'capsule': g = { kind: 'capsule', r: n(j.r), h: n(j.h) }; break;
      case 'prism': g = { kind: 'prism', poly: j.poly.map(([x, y]) => [n(x), n(y)] as const), h: n(j.h) }; break;
      case 'mesh': g = { kind: 'mesh', mesh: meshKeyOf(id, j.mesh), scale: n(j.scale) }; break;
      case 'machined': {
        const m = machine(j.poly, n(j.h), j.features, { seg: j.seg, steps: j.steps });
        return machinedShapes(m, look).map((x) => ({ ...x, pos: [x.pos[0] + base.pos[0], x.pos[1] + base.pos[1], x.pos[2] + base.pos[2]] as Vec3, solid: base.solid, visible: base.visible, weight: base.weight, moving: base.moving }));
      }
    }
    return [{ ...g, ...base } as Shape];
  });
}
function buildPin(j: PinJson, d: Record<string, number>, s: Record<string, number>): Pin {
  const n = (x: Num | undefined, dflt = 0) => (x === undefined ? dflt : evalNum(x, d, s));
  const extra = { ...(j.label ? { label: j.label } : {}), ...(j.color ? { color: j.color } : {}), ...(j.hole !== undefined ? { hole: n(j.hole) } : {}) };
  const head = { name: j.name, ...extra, pos: v3(j.pos, d, s), dir: v3(j.dir, d, s, [0, 0, 1]) };
  switch (j.role) {
    case 'supply': return { ...head, role: 'supply', min: n(j.min), max: n(j.max) };
    case 'source': return { ...head, role: 'source', volts: n(j.volts), typical: n(j.typical ?? j.volts), needs: !!j.needs };
    case 'gpio': return { ...head, role: 'gpio', io: j.io ?? 0, ...(j.input ? { input: true } : {}) };
    case 'out': return { ...head, role: 'out', ...(j.ref ? { ref: j.ref } : {}), ...(j.volts !== undefined ? { volts: n(j.volts) } : {}) };
    case 'io': return { ...head, role: 'io', ref: j.ref ?? '' };
    case 'high': case 'low': return { ...head, role: j.role, ch: j.ch ?? 1 };
    case 'nc': return { ...head, role: 'nc', why: j.why ?? '沒有模擬這支腳' };
    case 'in': return { ...head, role: 'in', ...(j.pull ? { pull: j.pull } : {}) };
    default: return { ...head, role: j.role } as Pin;
  }
}

/**
 * 零件 JSON → 程式用的零件型號。先用 validatePart 檢查；這裡只在算式算不出來時丟出錯誤。
 * 待補（null）的規格當 0，只能拿來預覽外形，不能存檔。
 */
export function compilePart(j: PartSpecJson): PartType {
  const spec = Object.fromEntries(Object.entries(j.spec).map(([k, p]) => [k, toParam(p)]));
  const frames = Object.entries(j.frames);
  return {
    name: j.name, group: j.group, ...(j.model ? { model: j.model } : {}), desc: j.desc, ...(j.limits ? { limits: j.limits } : {}),
    design: { ...(j.design ?? {}) }, spec, ...(j.material ? { material: j.material } : {}), ...(j.device ? { device: j.device } : {}), price: j.price ?? null,
    build: (c: Context): Built => {
      const { d, s } = c;
      const fr: Frames = Object.fromEntries(frames.map(([k, f]): [string, Frame] => [k, { label: f.label, ...at(...v3(f.pos, d, s), rotOf(f.rot, d, s)), ...(f.moving ? { moving: true } : {}), ...(f.shaft ? { shaft: true } : {}) }]));
      const jt = j.joint;
      const joint: JointDef | undefined = jt && {
        type: jt.type, pos: v3(jt.pos, d, s), axis: v3(jt.axis, d, s, [0, 0, 1]),
        range: jt.range ? [evalNum(jt.range[0], d, s), evalNum(jt.range[1], d, s)] : null,
        friction: jt.friction === undefined ? 0 : evalNum(jt.friction, d, s), damping: jt.damping === undefined ? 0 : evalNum(jt.damping, d, s),
        stiffness: jt.stiffness === undefined ? 0 : evalNum(jt.stiffness, d, s), rest: jt.rest === undefined ? 0 : evalNum(jt.rest, d, s), armature: jt.armature === undefined ? 0 : evalNum(jt.armature, d, s),
      };
      return {
        shapes: buildShapes(j.shapes, c, j.id), frames: fr, mate: at(...v3(j.mate.pos, d, s), rotOf(j.mate.rot, d, s)),
        ...(joint ? { joint } : {}), ...(j.pins?.length ? { pins: j.pins.map((p) => buildPin(p, d, s)) } : {}),
      };
    },
  };
}

// ─────────────────────────────── 檢查

export interface Issue { level: 'error' | 'warn'; path: string; msg: string }
export interface Checked { ok: boolean; issues: Issue[]; part: PartSpecJson | null }

const TOP_KEYS = new Set(['format', 'version', 'id', 'name', 'group', 'model', 'desc', 'limits', 'device', 'material', 'design', 'spec', 'shapes', 'frames', 'mate', 'joint', 'pins', 'price', 'meshes', 'origin']);
const PARAM_KEYS = new Set(['label', 'value', 'unit', 'grade', 'source', 'date', 'tol', 'critical', 'note']);
const SHAPE_KEYS = new Set(['kind', 'size', 'r', 'h', 'ri', 'poly', 'features', 'seg', 'steps', 'mesh', 'scale', 'pos', 'rot', 'look', 'solid', 'visible', 'weight', 'moving']);
const FRAME_KEYS = new Set(['label', 'pos', 'rot', 'moving', 'shaft']);
const JOINT_KEYS = new Set(['type', 'pos', 'axis', 'range', 'friction', 'damping', 'stiffness', 'rest', 'armature']);
const PIN_KEYS = new Set(['name', 'label', 'color', 'pos', 'dir', 'hole', 'role', 'min', 'max', 'volts', 'typical', 'needs', 'io', 'input', 'ref', 'ch', 'why', 'pull']);
const FIELD_KEYS = new Set(['label', 'unit', 'value', 'min', 'max', 'int', 'options']);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const KEY = /^[A-Za-z_][\w]{0,40}$/;
const DATE = /^\d{4}-\d\d-\d\d$/;
/** 控制字元（換行、tab 以外）不收 */
const BAD_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩]/;
const today = () => new Date().toISOString().slice(0, 10);

/**
 * 檢查零件 JSON：格式、單位、合理範圍。錯誤要改掉才能存；警告只是提醒。
 * 回傳的 part 是原資料（通過檢查時）；有錯誤時是 null。
 */
export function validatePart(raw: unknown): Checked {
  const issues: Issue[] = [];
  const err = (path: string, msg: string) => issues.push({ level: 'error', path, msg });
  const warn = (path: string, msg: string) => issues.push({ level: 'warn', path, msg });
  const done = (): Checked => { const ok = !issues.some((i) => i.level === 'error'); return { ok, issues, part: ok ? (raw as PartSpecJson) : null }; };
  if (!isObj(raw)) { err('', '不是零件資料（要是一個 JSON 物件）'); return done(); }
  const j = raw as Record<string, unknown>;
  for (const k of Object.keys(j)) if (!TOP_KEYS.has(k)) err(k, `不認得的欄位「${k}」；零件資料只能有規定的欄位`);
  if (j.format !== PART_FORMAT) err('format', `format 要是 "${PART_FORMAT}"`);
  if (j.version !== PART_VERSION) err('version', `version 要是 ${PART_VERSION}`);
  const text = (path: string, v: unknown, need: boolean, max: number) => {
    if (v === undefined || v === null || v === '') { if (need) err(path, '不能空白'); return; }
    if (typeof v !== 'string') { err(path, '要是文字'); return; }
    if (v.length > max) err(path, `太長（最多 ${max} 字）`);
    if (BAD_CHARS.test(v)) err(path, '含有看不見的控制字元');
    if (/javascript:|<\s*script|data:text\/html/i.test(v)) err(path, '含有程式碼或可執行的連結');
  };
  if (typeof j.id !== 'string' || !/^u_[a-z0-9_]{1,40}$/i.test(j.id)) err('id', '型號鍵要是 u_ 開頭，後面只用英數字和底線（最多 40 字）');
  text('name', j.name, true, 80); text('model', j.model, false, 120); text('desc', j.desc, false, 1000); text('limits', j.limits, false, 1000);
  if (typeof j.desc !== 'string') err('desc', '要有說明（可以是空字串）');
  if (!GROUPS.includes(j.group as Group)) err('group', `分類要是：${GROUPS.join('、')}`);
  const device = j.device as string | undefined;
  if (device !== undefined && !DATA_DEVICES.includes(device as DeviceKind)) err('device', device === 'engine' || device === 'esp32' ? `「${device}」的行為寫在程式裡（依內建型號查），不能用資料定義` : `不認得的 device「${String(device)}」；可用：${DATA_DEVICES.join('、')}`);
  if (j.material !== undefined && !(typeof j.material === 'string' && Object.hasOwn(MATERIALS, j.material))) err('material', `不認得的材料；可用：${Object.keys(MATERIALS).join('、')}`);

  // ── 尺寸欄位
  const design = isObj(j.design) ? j.design : {};
  if (j.design !== undefined && !isObj(j.design)) err('design', '要是物件');
  const dv: Record<string, number> = {};
  for (const [k, f] of Object.entries(design)) {
    const p = `design.${k}`;
    if (!KEY.test(k)) { err(p, '欄位名稱只能用英數字和底線'); continue; }
    if (!isObj(f)) { err(p, '要是物件'); continue; }
    for (const x of Object.keys(f)) if (!FIELD_KEYS.has(x)) err(`${p}.${x}`, `不認得的欄位「${x}」`);
    text(`${p}.label`, f.label, true, 60);
    if (!['mm', '°', '%', ''].includes(f.unit as string)) err(`${p}.unit`, '單位要是 mm、°、% 或空白（長度存公尺，mm 只是顯示）');
    const nums = ['value', 'min', 'max'].map((x) => f[x]);
    if (!nums.every((x) => typeof x === 'number' && Number.isFinite(x))) { err(p, 'value、min、max 都要是數字'); continue; }
    const [v, lo, hi] = nums as number[];
    if (lo > hi) err(p, '最小值比最大值大');
    else if (v < lo || v > hi) err(p, `預設值 ${v} 不在 ${lo}～${hi} 之間`);
    if (f.options !== undefined && !(Array.isArray(f.options) && f.options.every((o) => Array.isArray(o) && o.length === 2 && typeof o[0] === 'number' && typeof o[1] === 'string'))) err(`${p}.options`, '選項要是 [數值, 文字] 的清單');
    if (f.unit === 'mm' && hi > 100) warn(p, `長度存公尺；最大 ${hi} m 很大，確定不是把 mm 寫成 m？`);
    dv[k] = v;
  }

  // ── 規格
  const sv: Record<string, number> = {};
  if (!isObj(j.spec)) err('spec', '要有規格（可以是空物件）');
  const spec = isObj(j.spec) ? j.spec : {};
  const blanks: string[] = [];
  for (const [k, raw0] of Object.entries(spec)) {
    const p = `spec.${k}`;
    if (!KEY.test(k)) { err(p, '規格名稱只能用英數字和底線'); continue; }
    if (!isObj(raw0)) { err(p, '要是物件'); continue; }
    const q = raw0;
    for (const x of Object.keys(q)) if (!PARAM_KEYS.has(x)) err(`${p}.${x}`, `不認得的欄位「${x}」`);
    text(`${p}.label`, q.label, true, 80); text(`${p}.note`, q.note, false, 600); text(`${p}.source`, q.source, false, 600);
    if (q.value === null) { blanks.push(k); sv[k] = 0; }
    else if (typeof q.value !== 'number' || !Number.isFinite(q.value)) { err(`${p}.value`, '數值要是有限的數字（沒有資料請留空成 null）'); sv[k] = 0; }
    else sv[k] = q.value;
    if (typeof q.unit !== 'string') err(`${p}.unit`, '要寫單位（沒有單位寫空字串）');
    else {
      const want = expectedUnit(device, k);
      if (want !== undefined && q.unit !== want) {
        const conv = typeof q.value === 'number' ? convertUnit(q.value, q.unit, want) : null;
        err(`${p}.unit`, `單位要是「${want || '（無單位）'}」，收到「${q.unit}」${conv !== null ? `；換算後是 ${+conv.toPrecision(6)} ${want}` : '，兩者不能直接換算'}`);
      }
    }
    if (!['A', 'B', 'C', 'D'].includes(q.grade as string)) err(`${p}.grade`, '等級要是 A、B、C、D');
    if (typeof q.date !== 'string' || !DATE.test(q.date) || Number.isNaN(Date.parse(q.date))) err(`${p}.date`, '日期要寫成 2026-12-12 這樣');
    else if (q.date > today()) warn(`${p}.date`, '日期在未來');
    const src = typeof q.source === 'string' ? q.source.trim() : '';
    if (q.grade === 'A' || q.grade === 'B' || q.grade === 'C') {
      if (!src || src === ASSUME) err(`${p}.source`, `${q.grade} 級一定要寫來源（${q.grade === 'A' ? '量測紀錄' : q.grade === 'B' ? '規格書或產品頁' : '推算方式與根據'}）`);
      if (/AI 生成/.test(src)) err(`${p}.source`, 'AI 生成的數值只能是 D 級；對照規格書後再改等級與來源');
    } else if (q.grade === 'D' && !src) err(`${p}.source`, 'D 級也要寫「假設」或說明');
    if (q.value === null && q.grade !== 'D') err(`${p}.grade`, '待補的數值只能是 D 級');
    if (q.tol !== undefined) {
      const t = q.tol;
      if (!isObj(t)) err(`${p}.tol`, '公差格式不對');
      else if ('rel' in t) { if (!(typeof t.rel === 'number' && t.rel > 0 && t.rel <= 10)) err(`${p}.tol`, '相對公差 rel 要在 0～10 之間（0.1 代表 ±10%）'); }
      else if ('range' in t) { const r = t.range; if (!(Array.isArray(r) && r.length === 2 && r.every((x) => typeof x === 'number' && Number.isFinite(x)) && r[0] <= r[1])) err(`${p}.tol`, '範圍公差要是 [下限, 上限]'); else if (typeof q.value === 'number' && (q.value < r[0] || q.value > r[1])) warn(`${p}.tol`, '數值不在公差範圍內'); }
      else if ('sigma' in t) { if (!(typeof t.sigma === 'number' && t.sigma >= 0 && Number.isFinite(t.sigma))) err(`${p}.tol`, '標準差 sigma 要是 0 以上的數'); }
      else err(`${p}.tol`, '公差要用 rel、range 或 sigma 其中一種');
    }
    if (q.critical !== undefined && typeof q.critical !== 'boolean') err(`${p}.critical`, '要是 true 或 false');
  }
  for (const k of blanks) err(`spec.${k}.value`, `「${(spec[k] as { label?: string }).label ?? k}」待補：請填規格書上的數值與來源`);

  // ── device 必要的規格與範圍
  if (device && DEVICE_SPEC[device]) for (const k of Object.keys(DEVICE_SPEC[device])) if (!(k in spec)) err(`spec.${k}`, `「${device}」一定要有規格 ${k}（${DEVICE_SPEC[device][k] || '無單位'}）`);
  const has = (k: string) => k in spec && (spec[k] as ParamJson).value !== null && typeof (spec[k] as ParamJson).value === 'number';
  const range = (k: string, lo: number, hi: number, msg: string, level: 'error' | 'warn' = 'error') => { if (has(k) && !(sv[k] >= lo && sv[k] <= hi)) (level === 'error' ? err : warn)(`spec.${k}`, msg); };
  if (has('mass')) { if (!(sv.mass > 0)) err('spec.mass', '重量要大於 0'); else if (sv.mass > 5000) warn('spec.mass', `重量 ${sv.mass} kg 很重，確定單位是 kg？`); }
  if (!has('mass') && j.material === undefined && !blanks.includes('mass')) err('material', '要給材料（用體積算重量）或在規格寫重量 mass');
  if (device === 'stepper') {
    range('steps', 4, 1e4, '每轉全步數要在 4～10000（常見 200）');
    range('rated', 1e-3, 1e3, '額定相電流要大於 0');
    range('resistance', 1e-4, 1e4, '相電阻要大於 0（Ω）');
    range('inductance', 1e-7, 10, '相電感要在 1e-7～10 H（規格書常寫 mH，要除以 1000）');
    range('holding', 1e-5, 1e3, '保持轉矩要大於 0（N·m；N·cm 要除以 100）');
    range('rotorInertia', 1e-10, 10, '轉子慣量要大於 0（kg·m²；g·cm² 要乘 1e-7）');
  }
  if (device === 'stepDriver') {
    range('maxCurrent', 1e-3, 1e3, '電流上限要大於 0');
    range('rds', 0, 100, '導通電阻不能是負的');
    if (has('minV') && has('maxV') && !(sv.maxV > sv.minV)) err('spec.maxV', '最高供電要大於最低供電');
  }
  if (device === 'bldc') {
    range('kv', 1, 1e5, 'KV 要在 1～100000 rpm/V');
    range('resistance', 1e-5, 1e3, '線間電阻要大於 0（Ω；mΩ 要除以 1000）');
    range('noLoadCurrent', 0, 1e3, '空載電流不能是負的');
    range('polePairs', 1, 100, '極對數至少 1（磁極數的一半）');
    range('rotorInertia', 1e-10, 10, '轉子慣量要大於 0（kg·m²）');
    if (has('inductance')) range('inductance', 0, 1, '電感要在 0～1 H（µH 要乘 1e-6）');
  }
  if (device === 'esc') {
    range('continuous', 1e-3, 1e4, '連續電流要大於 0');
    range('ron', 0, 10, '導通電阻不能是負的');
  }
  if (device === 'dcmotor' || device === 'pwmServo' || device === 'busServo') {
    range('volts', 0.5, 1000, '額定電壓要在 0.5～1000 V');
    range('noLoadSpeed', 1e-3, 1e5, '空載轉速要大於 0（單位 rad/s；rpm × π/30）');
    range('noLoadCurrent', 0, 1e4, '空載電流不能是負的');
    range('torquePerAmp', 1e-9, 1e4, '每安培扭力要大於 0');
    range('friction', 0, 1e4, '摩擦扭力不能是負的');
    if (has('stallCurrent') && has('noLoadCurrent') && !(sv.stallCurrent > sv.noLoadCurrent)) err('spec.stallCurrent', `堵轉電流（${sv.stallCurrent} A）要大於空載電流（${sv.noLoadCurrent} A）`);
    if (['volts', 'stallCurrent', 'noLoadCurrent', 'noLoadSpeed', 'torquePerAmp'].every(has) && sv.stallCurrent > sv.noLoadCurrent && sv.noLoadSpeed > 0) {
      const R = sv.volts / sv.stallCurrent, ke = (sv.volts - sv.noLoadCurrent * R) / sv.noLoadSpeed, stall = sv.torquePerAmp * (sv.stallCurrent - sv.noLoadCurrent);
      if (sv.torquePerAmp > ke * 1.05) err('spec.torquePerAmp', `每安培扭力 ${+sv.torquePerAmp.toPrecision(4)} N·m/A 比反電動勢常數 ${+ke.toPrecision(4)} V·s/rad 大，效率會超過 100%；請對照規格書的堵轉扭力、堵轉電流、空載轉速`);
      else if (sv.torquePerAmp > ke * 1.0001) warn('spec.torquePerAmp', '每安培扭力略大於反電動勢常數（效率接近 100%），通常是規格書數值四捨五入');
      if (has('continuous') && !(stall > sv.continuous)) err('spec.continuous', `堵轉扭力（${+stall.toPrecision(4)} N·m，由每安培扭力 ×（堵轉電流 − 空載電流）算出）要大於額定扭力（${sv.continuous} N·m）`);
      if (has('peak') && has('continuous') && sv.peak < sv.continuous) err('spec.peak', '瞬間扭力上限要大於等於連續扭力上限');
    }
    range('full', 1e-4, 10, '出全力所需的角度誤差要在 0～10 rad');
    range('usPerRad', 10, 1e5, '每弧度脈寬不合理（常見約 640 µs/rad）', 'warn');
  }
  if (device === 'battery') {
    range('voltage', 0.5, 1000, '開路電壓要在 0.5～1000 V'); range('resistance', 1e-6, 100, '內阻要大於 0'); range('capacity', 1e-4, 1e5, '容量要大於 0（單位 Ah；mAh ÷ 1000）');
    range('usable', 0.01, 1, '可用電量比例要在 0～1'); range('maxCurrent', 1e-3, 1e5, '最大放電電流要大於 0');
    if (has('full') && has('voltage') && sv.full < sv.voltage) err('spec.full', `充飽電壓（${sv.full} V）不能比開路電壓（${sv.voltage} V）低`);
  }
  if (device === 'regulator') {
    range('efficiency', 0.01, 1, '轉換效率要在 0～1'); range('out', 0.1, 1000, '輸出電壓要大於 0'); range('maxCurrent', 1e-3, 1e5, '輸出電流上限要大於 0');
    if (has('minIn') && has('out') && sv.minIn <= sv.out) warn('spec.minIn', '最低輸入電壓沒有比輸出高；降壓模組通常要高一點');
    if (has('maxIn') && has('minIn') && sv.maxIn <= sv.minIn) err('spec.maxIn', '最高輸入電壓要大於最低輸入電壓');
  }
  if (device === 'driver') {
    range('resistance', 0, 100, '導通電阻不能是負的');
    if (has('peak') && has('continuous') && sv.peak < sv.continuous) err('spec.peak', '峰值電流要大於等於連續電流');
    if (has('tshut') && has('treset') && sv.tshut <= sv.treset) err('spec.treset', '過熱保護恢復溫度要比關閉溫度低');
  }
  if (device === 'gearbox') { range('efficiency', 0.01, 1, '傳動效率要在 0～1'); if (has('r1') && !(sv.r1 > 0)) err('spec.r1', '一檔齒比要大於 0'); }
  if (device === 'sonar' && has('range') && has('min') && sv.min >= sv.range) err('spec.min', '最近距離要比最遠距離小');
  for (const k of ['rwh', 'rha', 'tauW', 'tauH', 'rth', 'cth', 'tau']) if (has(k) && device && DEVICE_SPEC[device]?.[k] !== undefined) range(k, 1e-6, 1e7, `${k} 要大於 0`);
  range('efficiency', 0.01, 1, '效率要在 0～1');

  // ── 算式能不能算
  const num = (path: string, v: unknown, o: { min?: number; max?: number; pos?: boolean } = {}): number | null => {
    if (typeof v === 'number') { if (!Number.isFinite(v)) { err(path, '要是有限的數'); return null; } }
    else if (typeof v === 'string') {
      const pe = parseExpr(v);
      if (typeof pe === 'string') { err(path, pe); return null; }
      for (const k of pe.refs.d) if (!(k in dv)) err(path, `算式用到不存在的尺寸欄位 d.${k}`);
      for (const k of pe.refs.s) if (!(k in sv)) err(path, `算式用到不存在的規格 s.${k}`);
    } else { err(path, '要是數字或算式'); return null; }
    let x: number;
    try { x = evalNum(v as Num, dv, sv); } catch (e) { err(path, (e as Error).message); return null; }
    if (o.pos && !(x > 0)) err(path, `要大於 0（現在是 ${+x.toPrecision(4)}）`);
    else if (o.min !== undefined && x < o.min) err(path, `不能小於 ${o.min}（現在是 ${+x.toPrecision(4)}）`);
    else if (o.max !== undefined && x > o.max) err(path, `不能大於 ${o.max}（現在是 ${+x.toPrecision(4)}）`);
    return x;
  };
  const vec = (path: string, v: unknown, need = true): Vec3 | null => {
    if (v === undefined && !need) return null;
    if (!Array.isArray(v) || v.length !== 3) { err(path, '要是 [x, y, z] 三個數'); return null; }
    const out = v.map((x, i) => num(`${path}[${i}]`, x, { min: -1000, max: 1000 }));
    return out.every((x) => x !== null) ? (out as unknown as Vec3) : null;
  };
  const rot = (path: string, v: unknown) => {
    if (v === undefined) return;
    if (typeof v === 'string') { if (!Object.hasOwn(FACE, v)) err(path, `面的名稱要是 ${Object.keys(FACE).join('、')}`); return; }
    if (!Array.isArray(v) || v.length !== 4) { err(path, '旋轉要是 [w, x, y, z] 四元數或面的名稱'); return; }
    const q = v.map((x, i) => num(`${path}[${i}]`, x, { min: -2, max: 2 }));
    if (q.every((x) => x !== null)) { const l = Math.hypot(...(q as number[])); if (l < 1e-6) err(path, '四元數不能全是 0'); else if (Math.abs(l - 1) > 0.01) warn(path, '四元數長度不是 1，會自動正規化'); }
  };
  const keysOk = (path: string, o: Record<string, unknown>, allowed: Set<string>) => { for (const x of Object.keys(o)) if (!allowed.has(x)) err(`${path}.${x}`, `不認得的欄位「${x}」`); };

  // ── 外形
  const meshes = isObj(j.meshes) ? j.meshes : {};
  if (j.meshes !== undefined) {
    if (!isObj(j.meshes)) err('meshes', '要是物件');
    else for (const [k, m] of Object.entries(j.meshes)) {
      if (!KEY.test(k)) err(`meshes.${k}`, '名稱只能用英數字和底線');
      if (!isObj(m) || typeof m.tris !== 'string' || typeof m.name !== 'string') { err(`meshes.${k}`, '要有 name 和 tris（base64）'); continue; }
      if (m.tris.length > 40_000_000) err(`meshes.${k}`, '模型太大（最多約 30 MB）');
      else { try { const t = unb64(m.tris); if (!t.length || t.length % 9 || t.some((x) => !Number.isFinite(x))) err(`meshes.${k}`, '模型資料壞掉（三角形數不對或有非數字）'); } catch { err(`meshes.${k}`, '模型資料不是 base64'); } }
    }
  }
  let solidWeight = 0, movingShapes = 0;
  if (!Array.isArray(j.shapes) || !j.shapes.length) err('shapes', '至少要一個形狀');
  else if (j.shapes.length > 400) err('shapes', '形狀太多（最多 400 個）');
  else j.shapes.forEach((s0, i) => {
    const p = `shapes[${i}]`;
    if (!isObj(s0)) { err(p, '要是物件'); return; }
    const s = s0;
    keysOk(p, s, SHAPE_KEYS);
    vec(`${p}.pos`, s.pos, false); rot(`${p}.rot`, s.rot);
    if (s.look !== undefined && !LOOKS.includes(s.look as typeof LOOKS[number])) err(`${p}.look`, `外觀要是 ${LOOKS.join('、')}`);
    for (const b of ['solid', 'visible', 'moving']) if (s[b] !== undefined && typeof s[b] !== 'boolean') err(`${p}.${b}`, '要是 true 或 false');
    const w = s.weight === undefined ? 1 : num(`${p}.weight`, s.weight, { min: 0, max: 1e6 });
    switch (s.kind) {
      case 'box': { const v = vec(`${p}.size`, s.size); if (v && v.some((x) => !(x > 0))) err(`${p}.size`, '長寬高都要大於 0'); break; }
      case 'cyl': { const r = num(`${p}.r`, s.r, { pos: true }); num(`${p}.h`, s.h, { pos: true }); if (s.ri !== undefined) { const ri = num(`${p}.ri`, s.ri, { min: 0 }); if (r !== null && ri !== null && ri >= r) err(`${p}.ri`, '內半徑要比外半徑小'); } break; }
      case 'sphere': num(`${p}.r`, s.r, { pos: true }); break;
      case 'capsule': num(`${p}.r`, s.r, { pos: true }); num(`${p}.h`, s.h, { min: 0 }); break;
      case 'prism': case 'machined': {
        num(`${p}.h`, s.h, { pos: true });
        if (!Array.isArray(s.poly) || s.poly.length < 3 || s.poly.length > 1000) { err(`${p}.poly`, '輪廓要有 3～1000 個點'); break; }
        const pts = s.poly.map((q, k) => (Array.isArray(q) && q.length === 2 ? [num(`${p}.poly[${k}][0]`, q[0]), num(`${p}.poly[${k}][1]`, q[1])] : (err(`${p}.poly[${k}]`, '每個點要是 [x, y]'), [null, null])));
        if (pts.every((q) => q[0] !== null && q[1] !== null)) { const pr = polyProblem(pts as unknown as Poly); if (pr) err(`${p}.poly`, `輪廓有問題：${pr}`); }
        if (s.kind === 'machined') {
          if (!s.poly.every((q) => Array.isArray(q) && q.every((x) => typeof x === 'number'))) err(`${p}.poly`, '加工板的輪廓只能用數字');
          if (!Array.isArray(s.features)) err(`${p}.features`, '要是加工特徵的清單');
          else if (!issues.some((x) => x.level === 'error' && x.path.startsWith(p))) {
            try {
              const h = evalNum(s.h as Num, dv, sv), m = machine(s.poly as [number, number][], h, s.features as Feature[], { seg: s.seg as number, steps: s.steps as number });
              for (const pr of m.problems) err(`${p}.features[${pr.feature}]`, pr.message);
            } catch (e) { err(`${p}.features`, `加工特徵算不出來：${(e as Error).message}`); }
          }
        }
        break;
      }
      case 'mesh':
        num(`${p}.scale`, s.scale, { pos: true });
        if (typeof s.mesh !== 'string' || !Object.hasOwn(meshes, s.mesh)) err(`${p}.mesh`, '找不到這個模型；要放在 meshes 裡');
        break;
      default: err(`${p}.kind`, '形狀要是 box、cyl、sphere、capsule、prism、machined 或 mesh');
    }
    if ((s.solid ?? true) && w !== null && w > 0) solidWeight += w;
    if (s.moving) movingShapes++;
  });
  if (Array.isArray(j.shapes) && j.shapes.length && solidWeight <= 0) err('shapes', '至少要一個實心（solid）且重量比例大於 0 的形狀，才能分配重量與碰撞');

  // ── 接點、接觸面
  const frameNames = isObj(j.frames) ? Object.keys(j.frames) : [];
  if (!isObj(j.frames) || !frameNames.length) err('frames', '至少要一個接點');
  else if (frameNames.length > 200) err('frames', '接點太多（最多 200 個）');
  else for (const [k, f] of Object.entries(j.frames)) {
    const p = `frames.${k}`;
    if (!KEY.test(k)) err(p, '接點名稱只能用英數字和底線');
    if (!isObj(f)) { err(p, '要是物件'); continue; }
    keysOk(p, f, FRAME_KEYS);
    text(`${p}.label`, f.label, true, 60); vec(`${p}.pos`, f.pos); rot(`${p}.rot`, f.rot);
    if (f.moving && !j.joint) warn(p, '標成跟著輸出端動，但零件沒有關節');
  }
  if (!isObj(j.mate)) err('mate', '要有預設接觸面 { pos, rot }');
  else { keysOk('mate', j.mate, new Set(['pos', 'rot'])); vec('mate.pos', j.mate.pos); rot('mate.rot', j.mate.rot); }

  // ── 關節
  if (j.joint !== undefined) {
    const jt = j.joint;
    if (!isObj(jt)) err('joint', '要是物件');
    else {
      keysOk('joint', jt, JOINT_KEYS);
      if (!['hinge', 'slide', 'ball'].includes(jt.type as string)) err('joint.type', '關節種類要是 hinge（轉動）、slide（滑動）或 ball（球）');
      vec('joint.pos', jt.pos, false);
      const ax = vec('joint.axis', jt.axis, false);
      if (ax && Math.hypot(...ax) < 1e-9) err('joint.axis', '轉軸方向不能是 0');
      if (jt.range !== undefined && jt.range !== null) {
        if (!Array.isArray(jt.range) || jt.range.length !== 2) err('joint.range', '範圍要是 [下限, 上限] 或 null');
        else { const lo = num('joint.range[0]', jt.range[0]), hi = num('joint.range[1]', jt.range[1]); if (lo !== null && hi !== null && lo >= hi) err('joint.range', '下限要比上限小'); if (jt.type === 'hinge' && lo !== null && hi !== null && (lo < -2 * Math.PI - 1e-9 || hi > 2 * Math.PI + 1e-9)) warn('joint.range', '轉動範圍超過一圈；角度的單位是弧度'); }
      }
      for (const k of ['friction', 'damping', 'stiffness', 'armature']) if (jt[k] !== undefined) num(`joint.${k}`, jt[k], { min: 0 });
      if (jt.rest !== undefined) num('joint.rest', jt.rest);
    }
  } else if (movingShapes) warn('shapes', '有會動的形狀，但沒有關節；模擬時它們不會算進去');
  if (device && ACTUATED.has(device) && !(isObj(j.joint) && j.joint.type === 'hinge')) err('joint', `「${device}」要有轉動關節（joint.type = hinge）`);

  // ── 腳位
  const pins = Array.isArray(j.pins) ? j.pins : [];
  if (j.pins !== undefined && !Array.isArray(j.pins)) err('pins', '要是清單');
  const seen = new Set<string>();
  pins.forEach((q0, i) => {
    const p = `pins[${i}]`;
    if (!isObj(q0)) { err(p, '要是物件'); return; }
    const q = q0;
    keysOk(p, q, PIN_KEYS);
    if (typeof q.name !== 'string' || !/^[\w+\-.]{1,16}$/.test(q.name)) err(`${p}.name`, '腳位名稱 1～16 字，只用英數字和 + - _ .');
    else if (seen.has(q.name)) err(`${p}.name`, `腳位名稱「${q.name}」重複`); else seen.add(q.name);
    text(`${p}.label`, q.label, false, 60);
    if (q.color !== undefined && !(typeof q.color === 'string' && /^#[0-9a-f]{6}$/i.test(q.color))) err(`${p}.color`, '線色要寫成 #c8322b 這樣');
    vec(`${p}.pos`, q.pos); const dir = vec(`${p}.dir`, q.dir); if (dir && Math.hypot(...dir) < 1e-9) err(`${p}.dir`, '出線方向不能是 0');
    if (q.hole !== undefined) num(`${p}.hole`, q.hole, { pos: true, max: 0.05 });
    if (!ROLES.includes(q.role as PinRoleName)) { err(`${p}.role`, `角色要是 ${ROLES.join('、')}`); return; }
    if (q.role === 'supply') { const lo = num(`${p}.min`, q.min, { min: 0, max: 1000 }), hi = num(`${p}.max`, q.max, { min: 0, max: 1000 }); if (lo !== null && hi !== null && lo >= hi) err(p, `電壓範圍 ${lo}～${hi} V 不合理：下限要比上限小`); }
    if (q.role === 'source') { num(`${p}.volts`, q.volts, { min: 0, max: 1000 }); if (q.typical !== undefined) num(`${p}.typical`, q.typical, { min: 0, max: 1000 }); if (typeof q.needs !== 'boolean') err(`${p}.needs`, '要寫 needs：true 表示零件本身要先有電才有輸出'); }
    if (q.role === 'gpio' && !(Number.isInteger(q.io) && (q.io as number) >= 0 && (q.io as number) <= 48)) err(`${p}.io`, 'GPIO 編號要是 0～48 的整數');
    if (q.pull !== undefined && !(q.role === 'in' && (q.pull === 'up' || q.pull === 'down'))) err(`${p}.pull`, '只有輸入腳（in）可以寫板上上下拉：up 或 down');
    if (q.role === 'out' && q.volts !== undefined) num(`${p}.volts`, q.volts, { min: 0, max: 1000 });
    if ((q.role === 'out' || q.role === 'io') && q.ref !== undefined && typeof q.ref !== 'string') err(`${p}.ref`, '參考腳要寫腳位名稱');
    if (q.role === 'io' && typeof q.ref !== 'string') err(`${p}.ref`, '雙向腳要寫上拉到哪一支腳（ref）');
    if ((q.role === 'high' || q.role === 'low') && !(Number.isInteger(q.ch) && (q.ch as number) >= 1)) err(`${p}.ch`, '通道編號要是 1 以上的整數');
  });
  const names = new Map(pins.filter(isObj).map((q) => [q.name as string, q]));
  for (const q of pins.filter(isObj)) if ((q.role === 'out' || q.role === 'io') && typeof q.ref === 'string' && q.ref && !names.has(q.ref)) err(`pins.${String(q.name)}.ref`, `參考腳「${q.ref}」不存在`);
  if (device && DEVICE_PINS[device]) for (const [n, role] of DEVICE_PINS[device]) { const q = names.get(n); if (!q) err('pins', `「${device}」一定要有腳位 ${n}（${role}）`); else if (q.role !== role) err(`pins.${n}`, `腳位 ${n} 的角色要是 ${role}`); }
  if (device && POWERED.has(device)) {
    if (!pins.some((q) => isObj(q) && q.role === 'supply')) err('pins', `「${device}」要有供電腳（supply）`);
    if (!pins.some((q) => isObj(q) && q.role === 'gnd')) err('pins', `「${device}」要有接地腳（gnd）`);
  }
  if (device === 'dcmotor') {
    const enc = ['VCC', 'GND', 'A', 'B'].filter((n) => names.has(n));
    if (enc.length && enc.length < 4) err('pins', `編碼器腳位要 VCC、GND、A、B 四支一起有（現在只有 ${enc.join('、')}）`);
    if (enc.length === 4) {
      for (const [n, role] of [['VCC', 'supply'], ['GND', 'gnd'], ['A', 'out'], ['B', 'out']] as const) if (names.get(n)!.role !== role) err(`pins.${n}`, `編碼器腳位 ${n} 的角色要是 ${role}`);
      if (!('cpr' in spec)) err('spec.cpr', '有編碼器就要寫每輸出軸轉計數 cpr（count/rev）');
    }
  }
  if (device === 'regulator' && !pins.some((q) => isObj(q) && q.role === 'source' && q.needs === true)) err('pins', '降壓模組要有輸出腳（source，needs: true）');

  // ── 價格
  if (j.price !== undefined && j.price !== null) {
    const pr = j.price;
    if (!isObj(pr)) err('price', '要是物件或 null');
    else {
      if (pr.currency !== 'USD' && pr.currency !== 'EUR') err('price.currency', '幣別目前只收 USD、EUR');
      if (!(Array.isArray(pr.tiers) && pr.tiers.length && pr.tiers.every((t) => Array.isArray(t) && t.length === 2 && Number.isInteger(t[0]) && t[0] >= 1 && typeof t[1] === 'number' && t[1] > 0))) err('price.tiers', '價格要是 [[起訂量, 單價], …]，起訂量是 1 以上的整數、單價大於 0');
      if (!(Number.isInteger(pr.pack) && (pr.pack as number) >= 1)) err('price.pack', '一包幾個要是 1 以上的整數');
      text('price.source', pr.source, true, 600);
      if (typeof pr.date !== 'string' || !DATE.test(pr.date)) err('price.date', '日期要寫成 2026-12-12 這樣');
      text('price.note', pr.note, false, 300);
    }
  }
  if (j.origin !== undefined) {
    const o = j.origin;
    if (!isObj(o) || !['manual', 'export', 'import', 'ai'].includes(o.kind as string) || typeof o.at !== 'string') err('origin', '來源紀錄格式不對');
    else { text('origin.from', o.from, false, 600); text('origin.note', o.note, false, 600); }
  }
  // 能不能真的建出來
  if (!issues.some((i) => i.level === 'error')) {
    try {
      const t = compilePart(raw as unknown as PartSpecJson), dd = Object.fromEntries(Object.entries(t.design).map(([k, f]) => [k, f.value]));
      t.build({ d: dd, s: sv, poly: [[0, 0], [1, 0], [0, 1]], mesh: null, meshes: partMeshes(raw as unknown as PartSpecJson), look: 'alu' });
    } catch (e) { err('', `零件建不出來：${(e as Error).message}`); }
  }
  return done();
}

/** 給介面用：錯誤與警告各幾個 */
export const countIssues = (c: Checked) => ({ errors: c.issues.filter((i) => i.level === 'error').length, warns: c.issues.filter((i) => i.level === 'warn').length });

// ─────────────────────────────── 現有零件 → JSON

/** 依程式內建型號判斷的零件：匯出後的資料版本行為會不同 */
const TYPE_BOUND: Record<string, string> = {
  gear: '齒輪嚙合的節圓半徑由程式依型號「gear」與模數、齒數算出，資料版本接不上齒輪嚙合',
  pulley: '皮帶輪的節圓半徑由齒數 × 節距算出，外形在匯出時無法保留可調尺寸',
  caster: '萬向滾珠輪的接觸摩擦由程式依型號特別處理',
  esp32: '模擬依型號「esp32」找主控板，資料版本不會執行程式',
};
const STRENGTH_BOUND: Record<string, string> = { plate: '板', angle: 'L 形角材', channel: 'U 形支架', tube: '圓管', boxTube: '方管' };

export interface Exported { json: PartSpecJson | null; problems: string[]; notes: string[] }
export interface ExportSource { poly?: Poly; mesh?: string; meshes?: Meshes; features?: readonly Feature[]; date?: string }

/** 把 build() 的結果攤平成數字清單與結構簽章 */
function flatten(v: unknown, path: string, leaves: [string, number][], looks: [string, string][]): unknown {
  if (typeof v === 'number') { leaves.push([path, v]); return '#'; }
  if (typeof v === 'string') { if (path.endsWith('.look')) looks.push([path, v]); return v; }
  if (Array.isArray(v)) return v.map((x, i) => flatten(x, `${path}[${i}]`, leaves, looks));
  if (v instanceof Float32Array) return 'f32';
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, flatten(x, `${path}.${k}`, leaves, looks)]));
  return v;
}
const fmt = (x: number) => { const v = +x.toPrecision(12); return Object.is(v, -0) ? 0 : v; };
/** 係數 → 算式；全部是常數就回傳數字 */
function exprOf(c: number, terms: [string, number][]): Num {
  const t = terms.filter(([, b]) => b !== 0);
  if (!t.length) return c;
  const scale = Math.max(...t.map(([, b]) => Math.abs(b)), Math.abs(c));
  const parts: string[] = [];
  const cc = Math.abs(c) < 1e-12 * Math.max(scale, 1e-9) ? 0 : fmt(c);
  for (const [v, b] of t) { const k = fmt(b), sign = k < 0 ? '-' : '+', a = Math.abs(k); parts.push(`${sign} ${a === 1 ? '' : `${a} * `}${v}`); }
  let out = parts.join(' ').replace(/^\+ /, '').replace(/^- /, '-');
  if (cc) out += cc < 0 ? ` - ${-cc}` : ` + ${cc}`;
  return out;
}

/**
 * 現有零件型號 → 零件 JSON。用預設尺寸呼叫 build()，再把每個尺寸欄位與規格各自微調一點，
 * 找出外形、接點、腳位跟它們的線性關係，寫成算式，讓匯出的零件仍可以調尺寸、套覆寫值。
 * 不是線性的部分固定成預設值，列在 notes。完全做不到的回傳 json = null，原因列在 problems。
 */
export function exportPart(key: string, t: PartType, src: ExportSource = {}): Exported {
  const problems: string[] = [], notes: string[] = [];
  if (t.device === 'engine') problems.push('引擎的全油門扭力曲線與閉油門阻力寫在程式裡（engine.ts 依型號查），資料格式沒有曲線表');
  if (t.device && !DATA_DEVICES.includes(t.device) && t.device !== 'engine') problems.push(TYPE_BOUND[key] ?? `device「${t.device}」的行為依程式內建型號判斷`);
  if (TYPE_BOUND[key] && !problems.includes(TYPE_BOUND[key])) problems.push(TYPE_BOUND[key]);
  if (t.shape === 'mesh' && !(src.mesh && src.meshes?.[src.mesh])) problems.push('匯入 STL 的零件要從已放進機器人、帶有模型檔的那一顆匯出');
  if (problems.length) return { json: null, problems, notes };

  const PROBE = '\u0001material';
  const poly: Poly = src.poly && !polyProblem(src.poly) ? src.poly : [[-0.05, -0.03], [0.05, -0.03], [0.05, 0], [0.02, 0.03], [-0.05, 0.03]];
  const meshes = src.meshes ?? {}, features = src.features ?? [];
  const d0: Record<string, number> = Object.fromEntries(Object.entries(t.design).map(([k, f]) => [k, f.value]));
  const s0: Record<string, number> = Object.fromEntries(Object.entries(t.spec).map(([k, p]) => [k, p.value]));
  const run = (d: Record<string, number>, s: Record<string, number>) => {
    const b = t.build({ d, s, poly, mesh: src.mesh ?? null, meshes, look: PROBE, features });
    const leaves: [string, number][] = [], looks: [string, string][] = [];
    const sig = JSON.stringify(flatten({ shapes: b.shapes, frames: b.frames, mate: b.mate, joint: b.joint ?? null, pins: b.pins ?? [] }, '', leaves, looks));
    return { b, leaves, looks, sig };
  };
  let base: ReturnType<typeof run>;
  try { base = run(d0, s0); } catch (e) { return { json: null, problems: [`用預設值建不出來：${(e as Error).message}`], notes }; }
  const L0 = base.leaves.map(([, v]) => v);
  type Var = { name: string; v: number; set: (x: number) => ReturnType<typeof run> };
  const vars: Var[] = [
    ...Object.entries(t.design).filter(([, f]) => !f.options).map(([k, f]): Var => ({ name: `d.${k}`, v: f.value, set: (x) => run({ ...d0, [k]: x }, s0) })),
    ...Object.keys(t.spec).map((k): Var => ({ name: `s.${k}`, v: s0[k], set: (x) => run(d0, { ...s0, [k]: x }) })),
  ];
  // 選項欄位：換成別的選項會改變結構的，固定成預設選項
  for (const [k, f] of Object.entries(t.design)) {
    if (!f.options) continue;
    const other = f.options.find(([v]) => v !== f.value);
    if (!other) continue;
    try { if (run({ ...d0, [k]: other[0] }, s0).sig !== base.sig) notes.push(`「${f.label}」固定為「${f.options.find(([v]) => v === f.value)?.[1] ?? f.value}」：換選項會改變零件結構，資料格式無法表達`); } catch { /* 換了建不出來也一樣固定 */ }
  }
  const coef: number[][] = L0.map(() => vars.map(() => 0)), bad = new Set<number>();
  const ups: (number[] | null)[] = vars.map(() => null), dns: (number[] | null)[] = vars.map(() => null), hs: number[] = vars.map(() => 0);
  const farRuns: { at: number[]; leaves: number[] }[] = [];
  const frozenVars: string[] = [];
  vars.forEach((x, vi) => {
    const h = Math.max(Math.abs(x.v) * 1e-3, 1e-6);
    let up: ReturnType<typeof run>, dn: ReturnType<typeof run>;
    try { up = x.set(x.v + h); dn = x.set(x.v - h); } catch { frozenVars.push(x.name); return; }
    if (up.sig !== base.sig || dn.sig !== base.sig) { frozenVars.push(x.name); return; }
    ups[vi] = up.leaves.map(([, v]) => v); dns[vi] = dn.leaves.map(([, v]) => v); hs[vi] = h;
    L0.forEach((l0, i) => {
      const a = up.leaves[i][1], b = dn.leaves[i][1], slope = (a - b) / (2 * h), curve = Math.abs(l0 - (a + b) / 2);
      coef[i][vi] = Math.abs(slope) < 1e-9 * (Math.abs(l0) + 1e-6) / Math.max(Math.abs(x.v), 1e-6) ? 0 : slope;
      if (curve > 1e-12 * (1 + Math.abs(l0))) bad.add(i);
    });
  });
  // 一起改所有變數，檢查交互作用（乘積）與較大範圍的線性
  const far = (k: number) => {
    const d = { ...d0 }, s = { ...s0 };
    for (const [key2, f] of Object.entries(t.design)) if (!f.options && !frozenVars.includes(`d.${key2}`)) d[key2] = Math.min(f.max, Math.max(f.min, f.value * k));
    for (const key2 of Object.keys(t.spec)) if (!frozenVars.includes(`s.${key2}`)) s[key2] = s0[key2] * k;
    return { d, s };
  };
  for (const k of [1.07, 0.93]) {
    const { d, s } = far(k);
    let r: ReturnType<typeof run>;
    try { r = run(d, s); } catch { continue; }
    if (r.sig !== base.sig) continue;
    const at = vars.map((x) => (x.name.startsWith('d.') ? d[x.name.slice(2)] : s[x.name.slice(2)]));
    farRuns.push({ at, leaves: r.leaves.map(([, v]) => v) });
    L0.forEach((l0, i) => {
      if (bad.has(i)) return;
      const pred = l0 + coef[i].reduce((sum, b, vi) => sum + b * (at[vi] - vars[vi].v), 0);
      if (Math.abs(pred - r.leaves[i][1]) > 1e-9 * (1 + Math.abs(l0)) + 1e-12) bad.add(i);
    });
  }
  // 非線性的數字：先試試是不是單項式（常數 × 各變數的整數或半整數次方），例如 轉子慣量 × 減速比²
  const mono = (i: number): Num | null => {
    const l0 = L0[i];
    if (!l0) return null;
    const used = vars.map((x, vi) => [vi, coef[i][vi]] as const).filter(([, b]) => b !== 0);
    if (!used.length || used.some(([vi]) => !ups[vi] || !vars[vi].v)) return null;
    const ex = used.map(([vi, b]) => [vi, Math.round(((b * vars[vi].v) / l0) * 2) / 2, (b * vars[vi].v) / l0] as const);
    if (ex.some(([, e, raw]) => e === 0 || Math.abs(e - raw) > 1e-4 || Math.abs(e) > 4)) return null;
    const f = (at: (vi: number) => number) => ex.reduce((m, [vi, e]) => m * (at(vi) / vars[vi].v) ** e, l0);
    const ok = (want: number, got: number) => Math.abs(want - got) <= 1e-9 * (Math.abs(want) + Math.abs(got)) + 1e-15;
    for (const [vi] of ex) for (const [k, side] of [[1, ups[vi]!], [-1, dns[vi]!]] as const) if (!ok(f((v) => (v === vi ? vars[vi].v + k * hs[vi] : vars[v].v)), side[i])) return null;
    for (const r of farRuns) if (!ok(f((v) => r.at[v]), r.leaves[i])) return null;
    const C = ex.reduce((m, [vi, e]) => m / vars[vi].v ** e, l0);
    return [fmt(C), ...ex.map(([vi, e]) => (e === 1 ? vars[vi].name : `${vars[vi].name} ^ ${e}`))].join(' * ').replace(/^1 \* /, '');
  };
  // 其餘非線性的數字固定；用到的變數記下來
  const lost = new Map<string, Set<string>>();
  const leafVal: Num[] = L0.map((l0, i) => {
    const m = bad.has(i) ? mono(i) : null;
    if (m !== null) return m;
    if (bad.has(i)) {
      const path = base.leaves[i][0];
      const area = path.startsWith('.shapes') ? '外形' : path.startsWith('.frames') ? '接點' : path.startsWith('.joint') ? '關節' : path.startsWith('.pins') ? '腳位' : '接觸面';
      // 找出是哪些變數造成的：單獨微調時有變化的
      vars.forEach((x, vi) => { if (coef[i][vi] !== 0 || frozenVars.includes(x.name)) (lost.get(x.name) ?? lost.set(x.name, new Set()).get(x.name)!).add(area); });
      return l0;
    }
    const terms = vars.map((x, vi): [string, number] => [x.name, coef[i][vi]]).filter(([, b]) => b !== 0);
    const c = l0 - terms.reduce((sum, [n, b]) => sum + b * vars.find((x) => x.name === n)!.v, 0);
    return exprOf(c, terms.map(([n, b]) => [n, fmt(b)]));
  });
  // 被凍結（改了會換結構）的變數，在結構裡用到它的數字已經是常數
  for (const name of frozenVars) {
    const isDesign = name.startsWith('d.'), k = name.slice(2), f = isDesign ? t.design[k] : null;
    if (f?.int && f.label && !lost.has(name)) notes.push(`「${f.label}」改了會改變形狀數量，匯出後外形固定為 ${f.value}`);
    else if (isDesign && f) notes.push(`「${f.label}」對外形的影響無法寫成算式，匯出後外形固定為預設尺寸`);
  }
  for (const [name, areas] of lost) {
    const k = name.slice(2), label = name.startsWith('d.') ? t.design[k]?.label : t.spec[k]?.label;
    notes.push(`${[...areas].join('、')}裡有用「${label ?? k}」做乘除或分段計算的數值，固定為預設值；改它${name.startsWith('s.') ? '（或覆寫）' : ''}不會再改變這些數值`);
  }
  // 依路徑把算式放回去
  const lookAt = new Map(base.looks);
  const rebuild = (v: unknown, path: string): unknown => {
    if (typeof v === 'number') { const i = base.leaves.findIndex(([p]) => p === path); return i >= 0 ? leafVal[i] : v; }
    if (typeof v === 'string') return path.endsWith('.look') ? (lookAt.get(path) === PROBE ? 'material' : v) : v;
    if (Array.isArray(v)) return v.map((x, i) => rebuild(x, `${path}[${i}]`));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, rebuild(x, `${path}.${k}`)]));
    return v;
  };
  const out = rebuild({ shapes: base.b.shapes, frames: base.b.frames, mate: base.b.mate, joint: base.b.joint ?? null, pins: base.b.pins ?? [] }, '') as {
    shapes: (Record<string, unknown> & { kind: string })[]; frames: Record<string, Record<string, unknown>>; mate: Record<string, unknown>; joint: Record<string, unknown> | null; pins: Record<string, unknown>[];
  };
  const meshOut: PartSpecJson['meshes'] = {};
  const shapes = out.shapes.map((s): ShapeJson => {
    const { kind, pos, rot, look, solid, visible, weight, moving, ...g } = s;
    const place: Placement = { pos: pos as V3, rot: rot as RotJson, ...(look !== 'material' ? { look: look as string } : {}), ...(solid === false ? { solid: false } : {}), ...(visible === false ? { visible: false } : {}), ...(weight !== 1 ? { weight: weight as Num } : {}), ...(moving ? { moving: true } : {}) };
    if (kind === 'mesh') {
      const m = meshes[g.mesh as string];
      if (m && !meshOut.main) meshOut.main = { name: m.name, tris: b64(m.tris) };
      return { kind: 'mesh', mesh: 'main', scale: g.scale as Num, ...place };
    }
    if (kind === 'prism') return { kind: 'prism', poly: (g.poly as [Num, Num][]).map((q) => [q[0], q[1]]), h: g.h as Num, ...place };
    return { kind, ...g, ...place } as ShapeJson;
  });
  if (t.shape === 'poly') notes.push('自己畫的輪廓固定成匯出時的形狀（加工特徵也一樣）');
  if (STRENGTH_BOUND[key]) notes.push(`「結構強度」表依內建型號判斷${STRENGTH_BOUND[key]}的斷面，資料版本不會出現在強度計算`);
  const today0 = src.date ?? today();
  const json: PartSpecJson = {
    format: PART_FORMAT, version: PART_VERSION, id: `u_${key.replace(/[^A-Za-z0-9_]/g, '_')}`.slice(0, 42), name: t.name, group: t.group,
    ...(t.model ? { model: t.model } : {}), desc: t.desc, ...(t.limits ? { limits: t.limits } : {}), ...(t.device ? { device: t.device } : {}), ...(t.material ? { material: t.material } : {}),
    design: JSON.parse(JSON.stringify(t.design)),
    spec: Object.fromEntries(Object.entries(t.spec).map(([k, p]) => [k, { label: p.label, value: p.value, unit: p.unit, grade: p.grade, source: p.source, date: p.date, ...(p.tol ? { tol: p.tol } : {}), ...(p.critical ? { critical: true } : {}), ...(p.note ? { note: p.note } : {}) }])),
    shapes,
    frames: Object.fromEntries(Object.entries(out.frames).map(([k, f]) => [k, { label: f.label as string, pos: f.pos as V3, rot: f.rot as RotJson, ...(f.moving ? { moving: true } : {}), ...(f.shaft ? { shaft: true } : {}) }])),
    mate: { pos: out.mate.pos as V3, rot: out.mate.rot as RotJson },
    ...(out.joint ? { joint: out.joint as unknown as JointJson } : {}),
    ...(out.pins.length ? { pins: out.pins as unknown as PinJson[] } : {}),
    price: t.price ? JSON.parse(JSON.stringify(t.price)) : null,
    ...(Object.keys(meshOut).length ? { meshes: meshOut } : {}),
    origin: { kind: 'export', at: today0, from: `內建零件 ${key}` },
  };
  return { json, problems, notes };
}

/** 依面名稱取四元數，給介面用 */
export const faceQuat = (f: FaceName): Quat => FACE[f];
export { axisAngle };

// ─────────────────────────────── 登錄

/**
 * 把自訂零件登錄到零件型號表（通常傳 doc.ts 的 TYPES）。通過檢查的才登錄；
 * 已有同名的內建型號不覆蓋。回傳每個零件的結果（null 表示登錄成功）。
 */
export function installParts(list: readonly unknown[], types: Record<string, PartType>, builtIn: ReadonlySet<string> = new Set()): { id: string; error: string | null }[] {
  return list.map((raw) => {
    const c = validatePart(raw), id = (raw as { id?: unknown })?.id;
    const key = typeof id === 'string' ? id : '?';
    if (!c.ok || !c.part) return { id: key, error: c.issues.filter((i) => i.level === 'error').map((i) => i.msg).slice(0, 3).join('；') || '格式不對' };
    if (builtIn.has(c.part.id)) return { id: key, error: '跟內建零件同名' };
    types[c.part.id] = compilePart(c.part);
    return { id: key, error: null };
  });
}
