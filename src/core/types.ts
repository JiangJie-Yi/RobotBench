/** 零件型錄的共同格式。新增零件＝加一筆資料，編輯器、物理、接線都會自動支援 */
import { at, axisAngle, type Pose, type Vec3 } from './math.ts';
import type { Param } from './param.ts';
import type { Meshes, Poly, Shape } from './shapes.ts';
import type { Feature } from './features.ts';

/** 可自由設計的尺寸；長度一律存公尺，unit 決定介面怎麼顯示 */
export interface Field { label: string; unit: 'mm' | '°' | '%' | ''; value: number; min: number; max: number; int?: boolean; options?: readonly (readonly [number, string])[] }

export interface Frame extends Pose {
  label: string;
  /** 跟著輸出端一起動 */
  moving?: boolean;
  /** 要插進輪轂、齒輪的軸，允許重疊 */
  shaft?: boolean;
}
export type Frames = Record<string, Frame>;

export interface JointDef {
  type: 'hinge' | 'slide' | 'ball';
  pos: Vec3;
  axis: Vec3;
  /** rad 或 m；null 為不限制 */
  range: [number, number] | null;
  friction: number;
  damping: number;
  stiffness: number;
  /** 彈簧自然位置 */
  rest: number;
  armature: number;
}

/** 腳位的電氣角色，電路檢查只看這些，不看是哪個零件 */
export type PinRole =
  | { role: 'gnd' }
  /** 供電輸入 */
  | { role: 'supply'; min: number; max: number }
  /** 電源輸出；needs 是零件本身要先有電 */
  | { role: 'source'; volts: number; typical: number; needs: boolean }
  | { role: 'gpio'; io: number; input?: boolean }
  /** 邏輯輸入 */
  | { role: 'in'; /** 板上的上拉、下拉：沒接時的電位 */ pull?: 'up' | 'down' }
  /** 邏輯輸出；電壓等於 ref 腳的電壓，或固定 volts */
  | { role: 'out'; ref?: string; volts?: number }
  /** 雙向、內建上拉到 ref */
  | { role: 'io'; ref: string }
  | { role: 'bridge' }
  | { role: 'motor' }
  | { role: 'high' | 'low'; ch: number }
  | { role: 'bus' }
  | { role: 'nc'; why: string };
export type Pin = PinRole & { name: string; label?: string; /** 線色 */ color?: string; pos: Vec3; dir: Vec3; /** 孔徑 m；有值就畫焊孔 */ hole?: number };

export type DeviceKind = 'esp32' | 'battery' | 'regulator' | 'driver' | 'shifter' | 'imu' | 'dcmotor' | 'pwmServo' | 'busServo' | 'busAdapter' | 'sonar' | 'switch' | 'engine' | 'gearbox' | 'brake'
  /** 步進馬達、步進驅動器、無刷馬達、航模電調 */
  | 'stepper' | 'stepDriver' | 'bldc' | 'esc';

export interface Context { d: Record<string, number>; s: Record<string, number>; poly: Poly; mesh: string | null; meshes: Meshes; look: string; /** 加工板的孔、槽、凹槽、倒角 */ features?: readonly Feature[] }
export interface Built {
  shapes: Shape[];
  frames: Frames;
  /** 預設接觸面；z 指向零件內部。放到別的零件上時，這一面貼過去 */
  mate: Pose;
  joint?: JointDef;
  pins?: Pin[];
}
export interface Price { currency: 'USD' | 'EUR'; /** [起訂包數, 單價] */ tiers: [number, number][]; /** 一包幾個 */ pack: number; source: string; date: string; note?: string }
export type Group = '結構' | '關節' | '馬達' | '引擎與傳動' | '輪子' | '電源' | '控制與感測';

export interface PartType {
  name: string;
  group: Group;
  /** 型號；自製件沒有 */
  model?: string;
  desc: string;
  /** 型錄裡沒有模擬到、使用者該知道的事 */
  limits?: string;
  design: Record<string, Field>;
  spec: Record<string, Param>;
  /** 重量由材料密度乘體積算 */
  material?: string;
  shape?: 'poly' | 'mesh';
  device?: DeviceKind;
  price?: Price | null;
  build(c: Context): Built;
}

// ── 常用接點
export const DOWN = axisAngle([1, 0, 0], Math.PI);
export const FACE = {
  top: axisAngle([0, 0, 1], 0), bottom: DOWN,
  front: axisAngle([0, 1, 0], Math.PI / 2), back: axisAngle([0, 1, 0], -Math.PI / 2),
  left: axisAngle([1, 0, 0], -Math.PI / 2), right: axisAngle([1, 0, 0], Math.PI / 2),
} as const;
/** 長方體六個面的中心，z 朝外 */
export const faces = ([x, y, z]: Vec3, c: Vec3 = [0, 0, 0]): Frames => ({
  top: { label: '上面', ...at(c[0], c[1], c[2] + z / 2) }, bottom: { label: '下面', ...at(c[0], c[1], c[2] - z / 2, FACE.bottom) },
  front: { label: '前面', ...at(c[0] + x / 2, c[1], c[2], FACE.front) }, back: { label: '後面', ...at(c[0] - x / 2, c[1], c[2], FACE.back) },
  left: { label: '左面', ...at(c[0], c[1] + y / 2, c[2], FACE.left) }, right: { label: '右面', ...at(c[0], c[1] - y / 2, c[2], FACE.right) },
});
export const ends = (h: number): Frames => ({ top: { label: '上端', ...at(0, 0, h / 2) }, bottom: { label: '下端', ...at(0, 0, -h / 2, FACE.bottom) }, center: { label: '中心', ...at(0, 0, 0) } });
export const hinge = (o: Partial<JointDef> = {}): JointDef => ({ type: 'hinge', pos: [0, 0, 0], axis: [0, 0, 1], range: null, friction: 0, damping: 0, stiffness: 0, rest: 0, armature: 0, ...o });
export const mm = (label: string, value: number, min: number, max: number): Field => ({ label, unit: 'mm', value: value / 1000, min: min / 1000, max: max / 1000 });
