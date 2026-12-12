/** 雙輪平衡車：原本固定 18 個零件的那台，現在只是一份可以隨意改的文件 */
import program from '../programs/car.py?raw';
import { snap, Maker, pose } from '../core/maker.ts';
import { DEFAULT_TRIAL, type Doc, type Wire } from '../core/doc.ts';
import { axisAngle, type Quat } from '../core/math.ts';
import { FACE } from '../core/types.ts';

export type Turn = 0 | 1 | 2 | 3;
export interface Placement { level: 0 | 1 | 2; x: number; y: number; turn: Turn }
export const PLACED = { driverL: 'driver', driverR: 'driver', imu: 'imu', controller: 'esp32', regulator: 'reg5', shifter: 'shifter', battery: 'lipo3s' } as const;
export type PlacedId = keyof typeof PLACED;
export interface OldBuild { deck: number; place: Readonly<Record<PlacedId, Placement>> }
export const OLD_PLACE: OldBuild['place'] = {
  driverL: { level: 0, x: 0, y: 0.03, turn: 2 }, driverR: { level: 0, x: 0, y: -0.03, turn: 0 }, imu: { level: 1, x: 0, y: 0, turn: 0 }, controller: { level: 1, x: 0, y: 0.04, turn: 0 },
  regulator: { level: 1, x: 0, y: -0.03, turn: 0 }, shifter: { level: 1, x: 0, y: -0.052, turn: 0 }, battery: { level: 2, x: 0, y: 0, turn: 1 },
};
export const OLD_PARTS = ['plate0', 'bracketL', 'bracketR', 'motorL', 'motorR', 'driverL', 'driverR', 'posts0', 'plate1', 'imu', 'controller', 'regulator', 'shifter', 'posts1', 'plate2', 'battery', 'wheelL', 'wheelR'] as const;
const LABEL: Record<PlacedId, string> = { driverL: '左驅動板', driverR: '右驅動板', imu: '慣性感測器', controller: 'ESP32 控制板', regulator: '5 V 降壓板', shifter: '電平轉換板', battery: '電池' };

/** 右馬達是鏡射安裝，軸朝外轉的方向相反，所以馬達線與編碼器 A、B 都和左邊對調 */
export const CAR_WIRES: readonly Wire[] = [
  ['battery.+', 'driverL.VIN'], ['battery.+', 'driverR.VIN'], ['battery.+', 'regulator.VIN'], ['battery.-', 'driverL.GND'], ['battery.-', 'driverR.GND'], ['battery.-', 'regulator.GND'],
  ['regulator.VOUT', 'controller.5V'], ['regulator.GND', 'controller.GND1'], ['regulator.VOUT', 'shifter.HV'], ['controller.3V3', 'shifter.LV'],
  ['controller.3V3', 'imu.VIN'], ['controller.GND3', 'imu.GND'], ['controller.IO21', 'imu.SDA'], ['controller.IO22', 'imu.SCL'],
  ['controller.3V3', 'driverL.VDD'], ['controller.IO25', 'driverL.INA'], ['controller.IO26', 'driverL.INB'], ['controller.IO27', 'driverL.PWM'],
  ['controller.3V3', 'driverR.VDD'], ['controller.IO18', 'driverR.INA'], ['controller.IO19', 'driverR.INB'], ['controller.IO23', 'driverR.PWM'],
  ['driverL.OUTA', 'motorL.M1'], ['driverL.OUTB', 'motorL.M2'], ['driverR.OUTA', 'motorR.M2'], ['driverR.OUTB', 'motorR.M1'],
  ['regulator.VOUT', 'motorL.VCC'], ['regulator.GND', 'motorL.GND'], ['regulator.VOUT', 'motorR.VCC'], ['regulator.GND', 'motorR.GND'],
  ['motorL.A', 'shifter.H1'], ['motorL.B', 'shifter.H2'], ['motorR.A', 'shifter.H3'], ['motorR.B', 'shifter.H4'],
  ['shifter.L1', 'controller.IO34'], ['shifter.L2', 'controller.IO35'], ['shifter.L3', 'controller.VN'], ['shifter.L4', 'controller.VP'],
];

/** 依舊版的層板間距與擺放產生文件；installed 沒有的零件就不放 */
export function carDoc(b: OldBuild = { deck: 0.05, place: OLD_PLACE }, installed: readonly string[] = OLD_PARTS, wires: readonly Wire[] = CAR_WIRES, code = program): Doc {
  const m = new Maker('雙輪平衡車'), T = 0.003, axle = 0.04, has = (id: string) => installed.includes(id);
  const z = [0, 1, 2].map((i) => axle + 0.018 + i * b.deck), date = '2026-12-10';
  const over = (value: number, grade: 'B' | 'D', source: string) => ({ mass: { value, grade, source, date } });
  for (const i of [0, 1, 2] as const) {
    if (!has(`plate${i}`)) continue;
    m.add(`plate${i}`, 'plate', { name: ['底板', '中層板', '頂板'][i], material: 'acrylic', design: { x: 0.08, y: 0.16, z: T }, world: pose(0, 0, z[i]), ...(i ? { on: [`posts${i - 1}a`, 'top'] as [string, string] } : {}) });
    if (i < 2 && has(`posts${i}`)) [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(([sx, sy], k) => m.add(`posts${i}${'abcd'[k]}`, 'rod', {
      name: `${i ? '上' : '下'}層支柱 ${k + 1}`, material: 'brass', design: { r: 0.003, h: b.deck - T }, on: [`plate${i}`, 'top'], local: snap(pose(0, 0, -(b.deck - T) / 2), 0, [sx * 0.034, sy * 0.074, 0]), over: over(0.005, 'D', '支柱、螺絲、線材合計 40 g 平分到 8 支'),
    }));
  }
  if (has('plate0')) for (const [k, s] of [['L', 1], ['R', -1]] as const) {
    const side = s > 0 ? '左' : '右', out: Quat = s > 0 ? FACE.left : FACE.right;
    if (!has(`bracket${k}`)) continue;
    m.add(`bracket${k}`, 'angle', { name: `${side}馬達支架`, material: 'steel', design: { x: 0.027, z: 0.029, w: 0.025, t: 0.002 }, on: ['plate0', 'bottom'], world: pose(0, s * 0.0655, axle + 0.0165, axisAngle([0, 0, 1], (s * Math.PI) / 2)), over: over(0.0085, 'B', 'https://www.pololu.com/product/2676/specs') });
    if (!has(`motor${k}`)) continue;
    m.add(`motor${k}`, 'motor25', { name: `${side}馬達`, on: [`bracket${k}`, 'back'], world: pose(0, s * 0.077, axle, out) });
    if (has(`wheel${k}`)) m.add(`wheel${k}`, 'wheel80', { name: `${side}輪`, on: [`motor${k}`, 'shaft'], world: pose(0, s * 0.0865, axle, out) });
  }
  for (const id of Object.keys(PLACED) as PlacedId[]) {
    const p = b.place[id];
    if (has(id) && has(`plate${p.level}`)) m.add(id, PLACED[id], { name: LABEL[id], on: [`plate${p.level}`, 'top'], world: pose(p.x, p.y, z[p.level] + T / 2, axisAngle([0, 0, 1], (p.turn * Math.PI) / 2)) });
  }
  const ids = new Set(m.doc.parts.map((p) => p.id));
  m.doc.wires = wires.filter((w) => w.every((t) => ids.has(t.slice(0, t.indexOf('.')))));
  m.doc.program = code;
  m.doc.trial = { ...DEFAULT_TRIAL, pushForce: 6, tilt: 0.05, maxTurn: 45 };
  return m.doc;
}
