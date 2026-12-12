/**
 * 電源、控制板、感測器。焊孔座標（mm）以板子中心為原點，u、v 是從元件面看下去的右、上；
 * 零件座標 x = v、y = −u，板子底面 z = 0。
 *
 * 孔位來源（2026-12-10）：Pololu 鑽孔圖 md15a01（1451）、reg17a01（2831）、ls01a（2595）、imu06a（2798），
 * 腳名與感測器軸向依各產品頁的標示圖。ESP32-DevKitC V4 由 Espressif 腳位圖按 2.54 mm 腳距量出。
 */
import { at, type Vec3 } from '../math.ts';
import { on } from '../param.ts';
import { box, cyl, decor, type Shape } from '../shapes.ts';
import { faces, mm, type Pin, type PinRole, type PartType } from '../types.ts';
import { bridge, cell } from '../thermal.ts';
const VNH = 'ST VNH5019A-E 規格書（DocID15701）保護參數表：過熱關閉 150–200 °C（典型 175）、恢復 135 °C；數值由第三方副本查得，待對照原廠最新版';
const GENS = 'Gens ace 鋰電池使用說明：放電溫度 0–60 °C（https://www.freeflysystems.com/wp-content/uploads/2021/11/Gensace_safety_manual.pdf）';

const old = on('2026-12-10'), { b, c, d } = on('2026-12-11');
/** ESP32-DevKitC V4 兩排腳位，從天線端數過來（Espressif 使用手冊） */
export const J2 = ['3V3', 'EN', 'VP', 'VN', 'IO34', 'IO35', 'IO32', 'IO33', 'IO25', 'IO26', 'IO27', 'IO14', 'IO12', 'GND1', 'IO13', 'D2', 'D3', 'CMD', '5V'] as const;
export const J3 = ['GND2', 'IO23', 'IO22', 'TX', 'RX', 'IO21', 'GND3', 'IO19', 'IO18', 'IO5', 'IO17', 'IO16', 'IO4', 'IO0', 'IO2', 'IO15', 'D1', 'D0', 'CLK'] as const;
const RESERVED = new Set(['EN', 'D0', 'D1', 'D2', 'D3', 'CMD', 'CLK', 'TX', 'RX', 'IO0', 'IO2', 'IO12', 'IO15']);
type Role = PinRole & { label?: string };
const espRole = (n: string): Role => {
  if (RESERVED.has(n)) return { role: 'nc', why: '開機、燒錄或內部記憶體使用，不開放接線' };
  if (n.startsWith('GND')) return { role: 'gnd', label: 'GND' };
  if (n === '5V') return { role: 'supply', min: 4.5, max: 5.5 };
  if (n === '3V3') return { role: 'source', volts: 3.3, typical: 3.3, needs: true };
  const io = n === 'VP' ? 36 : n === 'VN' ? 39 : +n.slice(2);
  return { role: 'gpio', io, ...(io >= 34 ? { input: true, label: n[0] === 'V' ? `${n}（IO${io}）` : n } : {}) };
};

interface Pad { name: string; u: number; v: number; d: number }
const P = 2.54;
const column = (names: readonly string[], u: number, top: number, dia = 1.02): Pad[] => names.map((name, i) => ({ name, u, v: top - i * P, d: dia }));
type Chip = [number, number, number, number, number, string];
/** 尺寸 mm：[前後 v, 左右 u, 總高]；chips 為 [v 長, u 寬, 高, u, v, 外觀] */
interface Board { size: readonly [number, number, number]; overhang?: number; lift?: number; pcb: number; black?: boolean; pads: Pad[]; chips: Chip[]; extra?: (top: number) => Shape[]; role: (n: string) => Role }
function board(o: Board) {
  const [L, W, H] = o.size.map((n) => n / 1000), top = ((o.lift ?? 0) + o.pcb) / 1000, over = (o.overhang ?? 0) / 1000;
  const shapes: Shape[] = [
    box([L, W, H], 'pcb', [0, 0, H / 2], { visible: false }),
    ...(over ? [box([over, 0.018, 0.0012], 'pcbBlack', [L / 2 + over / 2, 0, top], { weight: 0 })] : []),
    decor(box([L, W, o.pcb / 1000], o.black ? 'pcbBlack' : 'pcb', [0, 0, top - o.pcb / 2000])),
    ...o.chips.map(([l, w, h, u, v, look]) => decor(box([l / 1000, w / 1000, h / 1000], look, [v / 1000, -u / 1000, top + h / 2000]))), ...(o.extra?.(top) ?? []),
  ];
  const pins: Pin[] = o.pads.map((p) => ({ name: p.name, ...o.role(p.name), pos: [p.v / 1000, -p.u / 1000, top] as Vec3, dir: [0, 0, 1] as Vec3, hole: p.d / 1000 }) as Pin);
  return { shapes, pins, frames: faces([L, W, H], [0, 0, H / 2]), mate: at(0, 0, 0) };
}
const nc = (why = '沒有模擬這支腳'): Role => ({ role: 'nc', why });

const DRIVER = 'https://www.pololu.com/product/1451', IMU = 'ST DS12140 Rev 3 表 2（https://www.st.com/resource/en/datasheet/lsm6dso.pdf）', BATT = 'https://www.gensace.de/ 首頁商品卡（3S 2200mAh 30C Soaring）', REG = 'https://www.pololu.com/product/2831', SR04 = 'https://cdn.sparkfun.com/datasheets/Sensors/Proximity/HCSR04.pdf';
const NP7 = 'Yuasa NP7-12 規格書 2019-02-26（https://res.cloudinary.com/sonepar-fr/raw/upload/s--wpLzFKbh--/v1/documents/894/NP7-12.pdf）';
/** 感測晶片在板上的位置，由標示圖量出 */
export const IMU_CHIP: Vec3 = [-0.0026, -0.0001, 0.0015];

const power = (p: Vec3, dir: Vec3, gap: number, volts: number, typical: number): Pin[] => [
  { name: '+', role: 'source', volts, typical, needs: false, color: '#c8322b', pos: [p[0], p[1] + gap / 2, p[2]], dir }, { name: '-', label: '−', role: 'gnd', color: '#1c1f1e', pos: [p[0], p[1] - gap / 2, p[2]], dir },
];

export const ELECTRONICS: Record<string, PartType> = {
  lipo3s: {
    name: '鋰聚合物電池 3S 2200 mAh', group: '電源', model: 'Gens ace Soaring 30C', device: 'battery', desc: '標稱 11.1 V，充飽 12.6 V。', limits: '電壓不會隨電量下降；出線位置為示意。', design: {},
    spec: {
      voltage: old.c('開路電壓', 11.1, 'V', BATT + '；3S 標稱', { tol: { range: [10.5, 12.6] }, critical: true, note: '範圍涵蓋快沒電到充飽' }), resistance: old.d('電池與線路內阻', 0.06, 'Ω', { tol: { range: [0.03, 0.15] }, critical: true }),
      capacity: old.b('容量', 2.2, 'Ah', BATT, { tol: { rel: 0.1 } }), usable: old.d('可用電量比例', 0.8, '', { tol: { range: [0.7, 0.85] } }), mass: old.b('重量', 0.1715, 'kg', BATT, { tol: { rel: 0.05 } }),
      maxCurrent: old.c('最大放電電流', 66, 'A', '30C × 2.2 Ah'), full: old.c('充飽電壓', 12.6, 'V', '3 × 4.2 V'),
      ...cell({ mass: 0.1715, rth: 7.5, tmax: 60, src: GENS }),
    },
    price: { currency: 'EUR', tiers: [[1, 19.99]], pack: 1, source: 'https://www.gensace.de/', date: '2026-12-10', note: '查詢當天缺貨' },
    build: ({ s }) => ({
      shapes: [box([0.1065, 0.035, 0.0215], 'orange', [0, 0, 0.01075]), decor(box([0.0003, 0.005, 0.005], 'red', [0.0533, 0.005, 0.01075])), decor(box([0.0003, 0.005, 0.005], 'black', [0.0533, -0.005, 0.01075]))],
      frames: faces([0.1065, 0.035, 0.0215], [0, 0, 0.01075]), mate: at(0, 0, 0), pins: power([0.05325, 0, 0.01075], [1, 0, 0], 0.01, s.full, s.voltage),
    }),
  },
  np7: {
    name: '鉛酸電池 12 V 7 Ah', group: '電源', model: 'Yuasa NP7-12', device: 'battery', desc: '短時間可放大電流，適合起動引擎。', limits: '電壓不會隨電量下降；端子位置為示意；沒有發電機充電。', design: {},
    spec: {
      voltage: b('開路電壓', 12, 'V', NP7 + '；標稱', { tol: { range: [11.6, 13] }, critical: true }), resistance: c('電池與線路內阻', 0.03, 'Ω', NP7 + '：1 kHz 內阻 23 mΩ，加線路估 7 mΩ', { tol: { range: [0.025, 0.06] } }),
      capacity: b('容量（20 小時率）', 7, 'Ah', NP7), usable: d('可用電量比例', 0.5, '', { tol: { range: [0.4, 0.8] } }), mass: b('重量', 2.2, 'kg', NP7, { note: '部分經銷商標 2.65–2.7 kg', tol: { range: [2.2, 2.7] } }),
      maxCurrent: b('最大放電電流（1 分鐘）', 48, 'A', NP7), surge: b('瞬間放電電流（1 秒）', 210, 'A', NP7), full: c('充飽電壓', 13.65, 'V', NP7 + '：浮充電壓'),
      ...cell({ mass: 2.2, rth: 1.7, tmax: 50, spec: 900 }),
    },
    price: null,
    build: ({ s }) => ({
      shapes: [box([0.151, 0.065, 0.094], 'black', [0, 0, 0.047]), decor(box([0.1, 0.0654, 0.04], 'white', [0, 0, 0.045])), decor(box([0.006, 0.005, 0.0035], 'red', [0.066, 0.02, 0.0957])), decor(box([0.006, 0.005, 0.0035], 'steel', [0.066, -0.02, 0.0957]))],
      frames: faces([0.151, 0.065, 0.094], [0, 0, 0.047]), mate: at(0, 0, 0), pins: power([0.066, 0, 0.0975], [0, 0, 1], 0.04, s.full, s.voltage),
    }),
  },
  battery: {
    name: '自訂電池', group: '電源', device: 'battery', desc: '自己填電壓、容量、內阻、重量。', limits: '預設數值全部是假設。', design: { x: mm('長', 140, 5, 1000), y: mm('寬', 45, 5, 1000), z: mm('高', 35, 5, 1000) },
    spec: { voltage: d('開路電壓', 11.1, 'V', { critical: true, tol: { rel: 0.08 } }), full: d('充飽電壓', 12.6, 'V'), resistance: d('電池與線路內阻', 0.03, 'Ω', { critical: true, tol: { rel: 0.5 } }), capacity: d('容量', 5, 'Ah', { tol: { rel: 0.1 } }), usable: d('可用電量比例', 0.8, ''), mass: d('重量', 0.4, 'kg', { tol: { rel: 0.1 } }), maxCurrent: d('最大放電電流', 100, 'A'), ...cell({ mass: 0.4, rth: 5, tmax: 60 }) }, price: null,
    build: ({ d: p, s }) => ({ shapes: [box([p.x, p.y, p.z], 'orange', [0, 0, p.z / 2])], frames: faces([p.x, p.y, p.z], [0, 0, p.z / 2]), mate: at(0, 0, 0), pins: power([p.x / 2, 0, p.z / 2], [1, 0, 0], Math.min(0.01, p.y / 2), s.full, s.voltage) }),
  },
  reg5: {
    name: '5 V 降壓板', group: '電源', model: 'Pololu 2831（D24V10F5）', device: 'regulator', desc: '輸入最高 36 V，輸出 5 V、1 A。', limits: '沒有防反接。', design: {},
    spec: { mass: old.b('重量', 0.001, 'kg', REG + '/specs'), out: old.b('輸出電壓', 5, 'V', REG), maxCurrent: old.b('輸出電流上限', 1, 'A', REG), efficiency: d('轉換效率', 0.88, '', { tol: { range: [0.8, 0.93] } }), minIn: old.b('最低輸入電壓', 5.8, 'V', REG) },
    price: { currency: 'USD', tiers: [[1, 13.95], [5, 12.83], [25, 11.81], [100, 10.86]], pack: 1, source: REG, date: '2026-12-10', note: '沒有防反接' },
    build: ({ s }) => board({
      size: [17.78, 12.7, 3.5], pcb: 1.6, pads: ['PG', 'SHDN', 'VIN', 'GND', 'VOUT'].map((name, i) => ({ name, u: -5.08 + i * P, v: -7.62, d: 1.02 })),
      chips: [[6.5, 6.5, 1.9, 2.6, -1.2, 'black'], [4, 3, 0.9, -3, 2.4, 'chip'], [2, 1.2, 1.2, 1, 5, 'tan'], [2, 1.2, 1.2, 3, 5, 'tan'], [2, 1.2, 1.2, 5, 5, 'tan'], [1.6, 3, 1.5, -3.4, -4.4, 'tan']],
      role: (n) => (n === 'VIN' ? { role: 'supply', min: s.minIn, max: 36 } : n === 'GND' ? { role: 'gnd' } : n === 'VOUT' ? { role: 'source', volts: s.out, typical: s.out, needs: true } : nc()),
    }),
  },
  regulator: {
    name: '自訂降壓模組', group: '電源', device: 'regulator', desc: '自己填輸出電壓與電流，例如給 PWM 伺服用的 6 V 大電流模組。', limits: '預設數值全部是假設。', design: { x: mm('長', 45, 5, 300), y: mm('寬', 25, 5, 300), z: mm('高', 14, 2, 100) },
    spec: { out: d('輸出電壓', 6, 'V', { critical: true }), maxCurrent: d('輸出電流上限', 8, 'A', { critical: true }), minIn: d('最低輸入電壓', 8, 'V'), maxIn: d('最高輸入電壓', 30, 'V'), efficiency: d('轉換效率', 0.88, ''), mass: d('重量', 0.02, 'kg') }, price: null,
    build: ({ d: p, s }) => ({
      shapes: [box([p.x, p.y, p.z], 'pcb', [0, 0, p.z / 2])], frames: faces([p.x, p.y, p.z], [0, 0, p.z / 2]), mate: at(0, 0, 0),
      pins: (['VIN', 'GND', 'VOUT', 'GND2'] as const).map((name, i) => ({ name, ...(name === 'VIN' ? { role: 'supply', min: s.minIn, max: s.maxIn } : name === 'VOUT' ? { role: 'source', volts: s.out, typical: s.out, needs: true } : { role: 'gnd', label: 'GND' }), pos: [(i < 2 ? -1 : 1) * p.x * 0.4, (i % 2 ? -1 : 1) * p.y * 0.3, p.z], dir: [0, 0, 1] }) as Pin),
    }),
  },

  esp32: {
    name: 'ESP32 控制板', group: '控制與感測', model: 'ESP32-DevKitC V4', device: 'esp32', desc: '執行 MicroPython 程式。一台機器人用一塊。', limits: '不模擬晶片本身、無線與中斷；每次硬體呼叫用固定時間代表。', design: {},
    spec: { mass: old.d('重量', 0.01, 'kg', { tol: { rel: 0.3 } }), current: old.d('耗電（換算到電池端）', 0.08, 'A', { tol: { range: [0.04, 0.2] } }), callTime: old.d('每次硬體呼叫的執行時間', 40, 'µs', { tol: { range: [15, 120] }, critical: true, note: '代表 MicroPython 在 ESP32 上的運算延遲，要用實機量' }) }, price: null,
    build: () => board({
      size: [48.26, 27.94, 8], overhang: 6, lift: 2.6, pcb: 1.6, black: true, pads: [...column(J2, -12.7, 9 * P), ...column(J3, 12.7, 9 * P)], role: espRole,
      chips: [[19.2, 18, 0.8, 0, 14.5, 'pcbBlack'], [17.6, 15.8, 3.1, 0, 13.6, 'silver'], [7.5, 8, 2.6, 0, -22.2, 'silver'], [3.4, 3.4, 0.9, 0, -13.6, 'chip'], [6.5, 3.5, 1.7, 0, -5.2, 'chip'], [4, 3, 1.8, -7.6, -21, 'white'], [4, 3, 1.8, 7.6, -21, 'white']],
      extra: () => [1, -1].map((k) => decor(box([0.04826, 0.0025, 0.0026], 'black', [0, k * 0.0127, 0.0013]))),
    }),
  },
  driver: {
    name: '馬達驅動板', group: '控制與感測', model: 'Pololu 1451（VNH5019）', device: 'driver', desc: '推一顆直流馬達，5.5–24 V、連續約 12 A。', limits: 'PWM 以平均電壓近似；升溫只算導通損失、不算切換損失，也沒有模擬電流回授腳。', design: {},
    spec: { mass: old.b('重量', 0.0065, 'kg', DRIVER + '/specs'), resistance: old.c('導通電阻', 0.036, 'Ω', DRIVER + '：每臂典型 18 mΩ，電流經過兩臂', { tol: { rel: 0.5 } }), continuous: old.b('連續電流', 12, 'A', DRIVER), peak: old.b('峰值電流', 30, 'A', DRIVER) , ...bridge({ ron: 0.036, continuous: 12, shut: 150, reset: 135, tau: 40, src: VNH }) },
    price: { currency: 'USD', tiers: [[1, 19.95], [5, 18.35], [25, 16.89], [100, 15.53]], pack: 1, source: DRIVER, date: '2026-12-10' },
    build: () => board({
      size: [27.94, 38.1, 7.6], pcb: 1.6, pads: [...column(['INA', 'ENA', 'PWM', 'CS', 'ENB', 'INB', 'VDD', 'GND2', 'VOUT', 'GND3'], -17.78, 11.43), ...['OUTA', 'OUTB', 'GND', 'VIN'].map((name, i) => ({ name, u: 16.13, v: 10.03 - i * 5, d: 2.18 }))],
      chips: [[16, 15.7, 3.5, -1, 4.4, 'chip'], [5, 6, 1.75, 8, -10.5, 'chip'], [4, 2, 2, 12.5, -10.5, 'tan'], [6.6, 6.6, 1, -4.6, -9.7, 'black'], [3, 1.6, 0.8, 11, 7, 'white']],
      extra: (top) => [decor(cyl(0.00315, 0.0058, 'silver', [-0.0097, 0.0046, top + 0.0031]))],
      role: (n) => (n === 'VIN' ? { role: 'supply', min: 5.5, max: 24 } : n === 'VDD' ? { role: 'supply', min: 2.5, max: 5.5 } : n === 'GND' || n === 'GND2' ? { role: 'gnd', label: 'GND' } : n.startsWith('OUT') ? { role: 'bridge' } : ['INA', 'INB', 'PWM'].includes(n) ? { role: 'in' } : nc()),
    }),
  },
  shifter: {
    name: '電平轉換板', group: '控制與感測', model: 'Pololu 2595', device: 'shifter', desc: '四個通道，把 5 V 訊號轉成 3.3 V，反向也可以。', design: {}, spec: { mass: old.b('重量', 0.0003, 'kg', 'https://www.pololu.com/product/2595/specs') },
    price: { currency: 'USD', tiers: [[1, 3.49], [5, 3.21], [25, 2.95], [100, 2.72]], pack: 1, source: 'https://www.pololu.com/product/2595', date: '2026-12-10' },
    build: () => board({
      size: [12.7, 10.16, 2], pcb: 1.2, pads: [...column(['LV', 'L1', 'L2', 'L3', 'L4'], -3.81, 5.08), ...column(['HV', 'H1', 'H2', 'H3', 'H4'], 3.81, 5.08)],
      chips: [[2.9, 1.6, 0.8, 0.9, 2, 'chip'], [2.9, 1.6, 0.8, -0.9, -2.4, 'chip'], [0.8, 1.6, 0.5, -0.8, 5, 'black'], [0.8, 1.6, 0.5, 1.2, -5, 'black']],
      role: (n) => (n === 'LV' ? { role: 'supply', min: 1.5, max: 7 } : n === 'HV' ? { role: 'supply', min: 1.5, max: 18 } : { role: n[0] === 'H' ? 'high' : 'low', ch: +n[1] }),
    }),
  },
  imu: {
    name: '慣性感測器', group: '控制與感測', model: 'Pololu 2798（LSM6DSO）', device: 'imu', desc: '量角速度與加速度，I2C 位址 0x6B。板上 X 箭頭是零件的 x 方向。', design: {},
    spec: {
      mass: old.b('重量', 0.0006, 'kg', 'https://www.pololu.com/product/2798'), gyroNoise: old.b('陀螺儀雜訊密度', 3.8e-3, 'dps/√Hz', IMU), gyroBias: old.b('陀螺儀零點偏移', 0, 'dps', IMU, { tol: { sigma: 1 }, critical: true, note: '規格書典型 ±1 dps，這裡當成 1 個標準差' }),
      accelNoise: old.b('加速度計雜訊密度（±2 g）', 70e-6, 'g/√Hz', IMU), accelBias: old.b('加速度計零點偏移', 0, 'g', IMU, { tol: { sigma: 0.02 }, critical: true, note: '規格書典型 ±20 mg' }), scaleError: old.b('靈敏度誤差', 0, '', IMU, { tol: { sigma: 0.01 } }),
      mountAngle: old.d('安裝傾斜', 0, 'rad', { tol: { sigma: 0.0087 }, critical: true, note: '組裝誤差，假設標準差 0.5°' }),
    },
    price: { currency: 'USD', tiers: [[1, 19.95], [5, 18.35], [25, 16.89], [100, 15.53]], pack: 1, source: 'https://www.pololu.com/product/2798', date: '2026-12-10' },
    build: () => board({
      size: [22.86, 12.7, 3], pcb: 1.6, pads: [...column(['VDD', 'VIN', 'GND', 'SDA', 'SCL', 'SDO', 'CS', 'INT2', 'INT1'], -5.08, 10.16), ...column(['GNDx', 'SDx', 'SCx', 'SDO_Aux', 'OCS_Aux'], 5.08, 5.08)],
      chips: [[3, 2.5, 0.86, 0.1, -2.6, 'chip'], [1.6, 2.9, 1.1, -1.9, 8.8, 'chip'], [1.2, 2, 0.9, 0, 2.4, 'chip'], [1.2, 2, 0.8, 2.6, 5.4, 'tan'], [1.2, 2, 0.8, 2.6, 3.8, 'tan']],
      role: (n) => (n === 'VIN' ? { role: 'supply', min: 1.8, max: 5.5 } : n === 'GND' ? { role: 'gnd' } : n === 'SDA' || n === 'SCL' ? { role: 'io', ref: 'VIN' } : nc()),
    }),
  },
  busAdapter: {
    name: '匯流排伺服轉接板', group: '控制與感測', model: 'Waveshare Bus Servo Adapter (A)', device: 'busAdapter', desc: '把 ESP32 的 UART 轉成單線匯流排，並把電源送給伺服。原廠標示 TX 接 TX、RX 接 RX，跳線放 A。',
    limits: '端子位置為示意；UART 電位原廠沒寫，假設 3.3 V 可用。', design: {},
    spec: { mass: b('重量', 0.016, 'kg', 'https://www.waveshare.com/bus-servo-adapter-a.htm', { note: '可能是含包裝的出貨重量' }), maxCurrent: d('板上走線電流上限', 10, 'A', { note: '原廠沒有標示' }) },
    price: { currency: 'USD', tiers: [[1, 4.99]], pack: 1, source: 'https://www.waveshare.com/bus-servo-adapter-a.htm', date: '2026-12-11' },
    build: () => board({
      size: [42, 33, 12], pcb: 1.6, pads: [...['TX', 'RX', 'GND3', '3V3'].map((name, i) => ({ name, u: -13, v: 4 - i * P, d: 1.02 })), ...['VIN', 'GND'].map((name, i) => ({ name, u: 12, v: 5 - i * 5, d: 2 })), ...['SGND', 'SV', 'DATA'].map((name, i) => ({ name, u: i * P, v: -18, d: 1.02 }))],
      chips: [[9, 14, 10, -9, 15, 'black'], [7.5, 9, 3, -11, -15, 'silver'], [5, 7.6, 5, 2.5, -12.5, 'white'], [4, 4, 1, 0, 0, 'chip'], [3, 3, 1, 6, 4, 'chip']],
      role: (n) => (n === 'VIN' ? { role: 'supply', min: 5, max: 12.6 } : n.startsWith('GND') || n === 'SGND' ? { role: 'gnd', label: n === 'SGND' ? '伺服 GND' : 'GND' } : n === 'SV' ? { role: 'source', volts: 0, typical: 0, needs: true, label: '伺服 V+' } : n === 'DATA' ? { role: 'bus', label: '伺服 DATA' } : n === 'TX' ? { role: 'in', label: 'TX（接 ESP32 發送腳）' } : n === 'RX' ? { role: 'out', volts: 3.3, label: 'RX（接 ESP32 接收腳）' } : nc('轉接板自己供電，不用接')),
    }),
  },
  sonar: {
    name: '超音波測距 HC-SR04', group: '控制與感測', model: 'HC-SR04', device: 'sonar', desc: '量 2 cm 到 4 m。回波是 5 V 訊號，要經過電平轉換才能進 ESP32。', limits: '只取量測角內幾條射線的最近距離；不算材質吸音與多重反射。', design: {},
    spec: { mass: d('重量', 0.0085, 'kg'), range: b('最遠', 4, 'm', SR04), min: b('最近', 0.02, 'm', SR04), noise: c('測距雜訊', 0.0015, 'm', SR04 + '：精度 3 mm，當成兩個標準差'), angle: b('量測角', (15 * Math.PI) / 180, 'rad', SR04) }, price: null,
    build: () => board({
      size: [20, 45, 3], pcb: 1.6, chips: [[5, 8, 1.2, 0, 0, 'chip']], pads: ['VCC', 'TRIG', 'ECHO', 'GND'].map((name, i) => ({ name, u: -3.81 + i * P, v: -8.5, d: 1.02 })),
      extra: (top) => [1, -1].flatMap((k) => [cyl(0.008, 0.012, 'silver', [0, k * 0.013, top + 0.006]), decor(cyl(0.0065, 0.0003, 'black', [0, k * 0.013, top + 0.0121]))]),
      role: (n) => (n === 'VCC' ? { role: 'supply', min: 4.5, max: 5.5 } : n === 'GND' ? { role: 'gnd' } : n === 'TRIG' ? { role: 'in' } : { role: 'out', ref: 'VCC' }),
    }),
  },
  contact: {
    name: '接觸開關', group: '控制與感測', device: 'switch', desc: '被壓到就導通。可當腳底接觸感測或碰撞開關；COM 接地、NO 接 ESP32，程式開內部上拉。', limits: '預設數值全部是假設。', design: { x: mm('長', 12, 2, 300), y: mm('寬', 6, 2, 300), z: mm('高', 6, 1, 100) },
    spec: { mass: d('重量', 0.002, 'kg'), force: d('動作力', 0.6, 'N', { tol: { rel: 0.3 } }), friction: d('對地面的摩擦係數', 0.6, '', { tol: { rel: 0.4 } }) }, price: null,
    build: ({ d: p }) => ({
      shapes: [box([p.x, p.y, p.z], 'black', [0, 0, p.z / 2]), decor(box([p.x * 0.4, p.y * 0.5, 0.0004], 'red', [0, 0, p.z + 0.0002]))], frames: faces([p.x, p.y, p.z], [0, 0, p.z / 2]), mate: at(0, 0, 0),
      pins: [{ name: 'COM', role: 'gnd', pos: [-p.x / 2, p.y * 0.25, p.z / 2], dir: [-1, 0, 0] }, { name: 'NO', label: '訊號 NO', role: 'out', volts: 0, pos: [-p.x / 2, -p.y * 0.25, p.z / 2], dir: [-1, 0, 0] }],
    }),
  },
};
