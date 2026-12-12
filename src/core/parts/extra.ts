/**
 * 擴充零件庫：只用現有 device（dcmotor、pwmServo、busServo、battery），每個零件都附原廠規格頁或規格書。
 * 數值查詢日期 2026-12-11。原廠沒給的值標 C（寫推算方式）或 D（寫明是假設）。
 * 併進索引的方法見 notes/handoff/parts.md。
 */
import { at, DEG, type Vec3 } from '../math.ts';
import { on, type Param } from '../param.ts';
import { box, cyl, decor, type Shape } from '../shapes.ts';
import { FACE, hinge, type Field, type Pin, type PartType, type Price } from '../types.ts';
import { cell, windings } from '../thermal.ts';
import { KGCM, LEADS } from './drives.ts';

const { b, c, d } = on('2026-12-11');
const RPM = Math.PI / 30;
const TODAY = '2026-12-11';

// ── 有刷直流減速馬達（Pololu，數值換算到輸出軸）
const PLUG = { x: 0.0085, pitch: 0.00254, z: 0.0026 };
/** 與 drives.ts 的 motorBody 相同畫法：六芯接頭在側面靠尾端 */
function motorBody(r: number, l: number, gear: number, shaftR: number, shaft: number) {
  const cap = 0.012, can = l - cap - gear, pz = -l + 3.2 * PLUG.pitch;
  const shapes: Shape[] = [
    cyl(r, l, 'silver', [0, 0, -l / 2], { visible: false }),
    decor(cyl(r, gear, 'silver', [0, 0, -gear / 2])), decor(cyl(r * 0.96, can, 'steel', [0, 0, -gear - can / 2])), decor(cyl(r * 0.96, cap, 'black', [0, 0, -l + cap / 2])),
    { ...cyl(shaftR, shaft, 'silver', [0, 0, shaft / 2], { moving: true }), weight: 0 },
    decor(box([PLUG.x, PLUG.z, 6 * PLUG.pitch], 'plug', [r + PLUG.x / 2, 0, pz])),
  ];
  const pins: Pin[] = LEADS.map(([name, label, color], i) => ({
    name, label, color, pos: [r + PLUG.x, 0, pz + (i - 2.5) * PLUG.pitch] as Vec3, dir: [1, 0, 0] as Vec3,
    ...(name[0] === 'M' ? { role: 'motor' as const } : name === 'VCC' ? { role: 'supply' as const, min: 3.5, max: 20 } : name === 'GND' ? { role: 'gnd' as const } : { role: 'out' as const, ref: 'VCC' }),
  }));
  return {
    shapes, pins,
    frames: { shaft: { label: '輸出軸', ...at(0, 0, shaft), moving: true, shaft: true }, face: { label: '端面', ...at(0, 0, 0) }, back: { label: '尾端', ...at(0, 0, -l, FACE.bottom) }, side: { label: '側面', ...at(-r, 0, -l / 2, FACE.back) }, side2: { label: '側面（上）', ...at(0, r, -l / 2, FACE.left) } },
    mate: at(0, 0, 0, FACE.bottom),
  };
}
const POLARITY = '紅黑線極性與轉向的對應、編碼器 A、B 的先後是假設，原廠沒有標示。堵轉值是原廠外插的理論值。不算背隙與電感；升溫的熱阻是假設值；齒輪箱長度為示意。';
const usd = (source: string, tiers: [number, number][], note?: string): Price => ({ currency: 'USD', tiers, pack: 1, source, date: TODAY, ...(note ? { note } : {}) });

interface Gearmotor { model: string; ratio: number; ratioText: string; length: number; mass: number; rpm: number; stall: number; cpr: number; tiers: [number, number][] }
/** 37D 12 V 附 64 CPR 編碼器（Helical Pinion） */
function motor37(o: Gearmotor): PartType {
  const S = `https://www.pololu.com/product/${o.model}`, SP = `${S}/specs`, i0 = 0.2, is = 5.5, perAmp = (o.stall * KGCM) / (is - i0);
  const gearboxLimit = 10;
  return {
    name: `37D 減速馬達 ${o.ratioText}`, group: '馬達', model: `Pololu ${o.model}`, device: 'dcmotor', desc: `12 V 有刷馬達，空載 ${o.rpm} rpm、堵轉 ${o.stall} kg·cm，含 64 CPR 編碼器。`, limits: POLARITY,
    design: {}, price: usd(S, o.tiers),
    spec: {
      volts: b('額定電壓', 12, 'V', SP), noLoadSpeed: b('空載轉速', o.rpm * RPM, 'rad/s', SP, { tol: { rel: 0.2 }, critical: true, note: `${o.rpm} rpm；±20% 是同廠 25D 頁面標示的典型公差，37D 頁面沒寫` }),
      noLoadCurrent: b('空載電流', i0, 'A', SP, { tol: { rel: 0.5 } }), stallCurrent: b('堵轉電流（外插）', is, 'A', SP, { tol: { rel: 0.1 }, critical: true, note: '±10% 是我方假設' }),
      torquePerAmp: c('每安培輸出扭力', perAmp, 'N·m/A', `堵轉扭力 ${o.stall} kg·cm ÷（堵轉電流 − 空載電流），${SP}`, { tol: { rel: 0.1 }, critical: true }),
      friction: c('齒輪箱與電刷摩擦', perAmp * i0, 'N·m', `空載電流 × 每安培扭力，${SP}`, { tol: { rel: 0.5 }, critical: true }),
      rotorInertia: d('轉子慣量（馬達軸）', 3e-6, 'kg·m²', { tol: { range: [1.5e-6, 6e-6] }, critical: true, note: '與 drives.ts 的 37D 相同假設' }),
      ratio: b('減速比', o.ratio, ':1', SP), cpr: b('編碼器每輸出軸轉計數（4 倍頻）', o.cpr, 'count/rev', SP), mass: b('重量', o.mass, 'kg', SP, { tol: { rel: 0.03 } }),
      continuous: o.stall > gearboxLimit
        ? b('連續扭力上限', gearboxLimit * KGCM, 'N·m', S, { note: '原廠對 37D 系列建議連續 10 kg·cm' })
        : d('連續扭力上限', (o.stall / 2) * KGCM, 'N·m', { note: `原廠系列建議 10 kg·cm 比這顆的堵轉 ${o.stall} kg·cm 還大，不適用；暫用堵轉的一半（最大功率點）` }),
      peak: b('瞬間扭力上限', 25 * KGCM, 'N·m', S, { note: '原廠對 37D 系列的瞬間上限 25 kg·cm' }),
      ...windings({ rwh: 3, rha: 9, tauW: 20, tauH: 700, tmax: 100 }),
    },
    build: ({ s }) => ({ ...motorBody(0.0185, o.length, 0.026, 0.003, 0.016), joint: hinge({ friction: s.friction, armature: s.rotorInertia * s.ratio ** 2 }) }),
  };
}
/** 25D 12 V HP 附 48 CPR 編碼器 */
function motor25(o: Gearmotor): PartType {
  const S = `https://www.pololu.com/product/${o.model}`, SP = `${S}/specs`, i0 = 0.3, is = 5, perAmp = (o.stall * KGCM) / (is - i0);
  return {
    name: `25D HP 減速馬達 ${o.ratioText}`, group: '馬達', model: `Pololu ${o.model}`, device: 'dcmotor', desc: `12 V 有刷馬達，空載 ${o.rpm} rpm、堵轉 ${o.stall} kg·cm，含 48 CPR 編碼器。`, limits: POLARITY,
    design: {}, price: usd(S, o.tiers),
    spec: {
      volts: b('額定電壓', 12, 'V', SP), noLoadSpeed: b('空載轉速', o.rpm * RPM, 'rad/s', SP, { tol: { rel: 0.2 }, critical: true, note: `${o.rpm} rpm，原廠標示 ±20%` }),
      noLoadCurrent: b('空載電流', i0, 'A', SP, { tol: { rel: 0.5 }, note: '原廠標示 ±50%' }), stallCurrent: b('堵轉電流（外插）', is, 'A', SP, { tol: { rel: 0.1 }, critical: true, note: '±10% 是我方假設' }),
      torquePerAmp: c('每安培輸出扭力', perAmp, 'N·m/A', `堵轉扭力 ${o.stall} kg·cm ÷（堵轉電流 − 空載電流），${SP}`, { tol: { rel: 0.1 }, critical: true }),
      friction: c('齒輪箱與電刷摩擦', perAmp * i0, 'N·m', `空載電流 × 每安培扭力，${SP}`, { tol: { rel: 0.5 }, critical: true }),
      rotorInertia: d('轉子慣量（馬達軸）', 8e-7, 'kg·m²', { tol: { range: [4e-7, 1.6e-6] }, critical: true, note: '與 drives.ts 的 25D 相同假設' }),
      ratio: b('減速比', o.ratio, ':1', SP), cpr: b('編碼器每輸出軸轉計數（4 倍頻）', o.cpr, 'count/rev', SP), mass: b('重量', o.mass, 'kg', SP, { tol: { rel: 0.03 } }),
      continuous: b('連續扭力上限', 4 * KGCM, 'N·m', S, { note: '原廠對 25D 系列建議連續 4 kg·cm' }), peak: b('瞬間扭力上限', 8 * KGCM, 'N·m', S, { note: '原廠對 25D 系列的間歇上限 8 kg·cm' }),
      ...windings({ rwh: 5, rha: 16, tauW: 12, tauH: 420, tmax: 100 }),
    },
    build: ({ s }) => ({ ...motorBody(0.0125, o.length, 0.021, 0.002, 0.0125), joint: hinge({ friction: s.friction, armature: s.rotorInertia * s.ratio ** 2 }) }),
  };
}
const T37: [number, number][] = [[1, 60.95], [5, 56.07], [25, 51.59], [100, 47.46]], T25: [number, number][] = [[1, 56.95], [5, 52.39], [25, 48.2], [100, 44.35]];

// ── 伺服
const servoPins = (pos: (i: number) => Vec3, dir: Vec3, min: number, max: number, bus: boolean): Pin[] => [
  { name: 'GND', role: 'gnd', color: '#1c1f1e', pos: pos(0), dir }, { name: 'V+', role: 'supply', min, max, color: '#c8322b', pos: pos(1), dir },
  bus ? { name: 'DATA', label: '匯流排 DATA', role: 'bus', color: '#3a6fc8', pos: pos(2), dir } : { name: 'SIG', label: '控制訊號', role: 'in', color: '#e0a52b', pos: pos(2), dir },
];
const limits = (deg: number, mech: number): Record<string, Field> => ({ lo: { label: '最小角度', unit: '°', value: -deg * DEG, min: -mech * DEG, max: 0 }, hi: { label: '最大角度', unit: '°', value: deg * DEG, min: 0, max: mech * DEG } });
const busId: Record<string, Field> = { id: { label: '匯流排 ID', unit: '', value: 1, min: 1, max: 253, int: true } };

/** 標準外形伺服：輸出軸在原點、朝 +z，殼體在下方；off = 殼體中心到軸心的距離 */
function boxServo(L: number, W: number, H: number, off: number, splineR: number, min: number, max: number, bus: boolean) {
  return ({ d: p, s }: { d: Record<string, number>; s: Record<string, number> }) => ({
    shapes: [box([L, W, H], 'black', [-off, 0, -H / 2]), cyl(splineR, 0.0025, 'brass', [0, 0, 0.00125], { moving: true }), cyl(Math.max(splineR * 2.5, 0.006), 0.002, 'white', [0, 0, 0.0035], { moving: true, weight: 0.5 })],
    frames: {
      horn: { label: '輸出盤', ...at(0, 0, 0.0045), moving: true }, top: { label: '殼上面', ...at(-off - L / 4, 0, 0) }, bottom: { label: '殼底', ...at(-off, 0, -H, FACE.bottom) },
      left: { label: '殼左側', ...at(-off, W / 2, -H / 2, FACE.left) }, right: { label: '殼右側', ...at(-off, -W / 2, -H / 2, FACE.right) }, back: { label: '殼尾端', ...at(-off - L / 2, 0, -H / 2, FACE.back) },
    },
    mate: at(-off, 0, -H),
    joint: hinge({ range: [p.lo, p.hi], friction: s.friction, armature: s.armature }),
    pins: servoPins((i) => [-off - L / 2, (i - 1) * 0.00254, -H * 0.8], [-1, 0, 0], min, max, bus),
  });
}

interface Pwm { volts: number; sec60: number; i0: number; is: number; stall: number; idle: number; mass: number; src: string }
/** 原廠規格書同一電壓下的空載、堵轉數值 → 馬達方程式 */
function servoSpec(o: Pwm): Record<string, Param> {
  // 規格書的堵轉電流若和堵轉扭力兜不起來（每安培扭力 > 反電動勢常數，效率會超過 100%），
  // 改用能量守恆反推：kt = ke ⇒ 堵轉扭力 × 空載轉速 × I = V ×（I − 空載電流）²，取較大根，標 C 級
  const T = o.stall * KGCM, w0 = (60 * DEG) / o.sec60;
  const ktOf = (is: number) => T / (is - o.i0), keOf = (is: number) => (o.volts - o.i0 * (o.volts / is)) / w0;
  const B = 2 * o.volts * o.i0 + T * w0, fixed = (B + Math.sqrt(B * B - 4 * o.volts * o.volts * o.i0 * o.i0)) / (2 * o.volts);
  const bad = ktOf(o.is) > keOf(o.is) * 1.0001, is = bad ? fixed : o.is;
  const perAmp = T / (is - o.i0);
  const stallCurrent = bad
    ? c('堵轉電流', is, 'A', `由堵轉扭力 ${o.stall} kg·cm、空載轉速、空載電流和 ${o.volts} V 反推（每安培扭力＝反電動勢常數）；規格書寫 ${o.is} A，但和堵轉扭力兜不起來（照用效率會超過 100%）。${o.src}`, { tol: { rel: 0.25 }, critical: true, note: `規格書值 ${o.is} A 不採用` })
    : b('堵轉電流', o.is, 'A', o.src, { tol: { rel: 0.15 }, critical: true, note: '公差是我方假設' });
  return {
    volts: b('額定電壓', o.volts, 'V', o.src), noLoadSpeed: b('空載轉速', (60 * DEG) / o.sec60, 'rad/s', o.src, { tol: { rel: 0.1 }, note: `${o.sec60} 秒轉 60°；±10% 是我方假設` }),
    noLoadCurrent: b('空載電流', o.i0, 'A', o.src, { tol: { rel: 0.3 } }), stallCurrent,
    torquePerAmp: c('每安培輸出扭力', perAmp, 'N·m/A', `堵轉扭力 ${o.stall} kg·cm ÷（堵轉電流 ${is.toFixed(2)} A − 空載電流），${o.src}`, { tol: { rel: 0.15 }, critical: true }),
    friction: c('摩擦扭力', perAmp * o.i0, 'N·m', '空載電流 × 每安培扭力', { tol: { rel: 0.5 } }),
    mass: b('重量', o.mass, 'kg', o.src, { tol: { rel: 0.03 } }), idle: b('待機電流', o.idle, 'A', o.src),
  };
}
const FT5121 = 'Feetech FT5121M 規格書 V1.0（https://www.pololu.com/file/0J1410/FT5121M-specs.pdf）';
const FT5313 = 'Feetech FT5313M 規格書 V1.0（https://www.pololu.com/file/0J1411/FT5313M-specs.pdf）';
const FS5106 = 'Feetech FS5106B 規格書 A/0 2021-07-29（https://www.pololu.com/file/0J1432/FS5106B-specs.pdf）';
const FS90 = 'Feetech FS90-C 規格書 V1.0（https://www.pololu.com/file/0J1435/FS90-specs.pdf）';
const PWM_LIMITS = '鎖附耳片沒有畫出；位置迴路增益與轉子慣量是假設值；升溫的熱阻是假設值；原廠沒有過熱保護資料。';
const US_120 = (1200 / 120) / DEG, US_180 = (2000 / 180) / DEG;

const STS3250 = 'https://www.feetechrc.com/562636', STS3046 = 'https://www.feetechrc.com/74v-40-kgcm-metal-shell-steel-teeth-360-degree-magnetic-code-single-shaft-ttl-serial-port-steering-gear', ST3020 = 'https://www.waveshare.com/wiki/ST3020_Servo';
const STS_NOTE = '通訊協定沿用 STS3215 的暫存器模型（4096 解析度、預設 P=32、70 °C 保護）；原廠頁沒寫明暫存器表，屬於同系列推定。';
const busCommon = (tmaxNote: string) => windings({ rwh: 5, rha: 16, tauW: 15, tauH: 360, tmax: 70, sensor: true, tmaxNote });

// ── 鋰離子電芯（Molicel）
const P45B = 'https://www.molicel.com/product/inr-21700-p45b/', P28A = 'https://www.molicel.com/product/inr-18650-p28a/';
const LION = '鋰離子電芯常見充飽 4.2 V、截止 2.5–3.0 V；Molicel 規格書要填表才能下載，尚未對照';
function cylCell(r: number, h: number) {
  return ({ s }: { s: Record<string, number> }) => ({
    shapes: [cyl(r, h, 'black', [0, 0, h / 2]), decor(cyl(r * 0.6, 0.0005, 'silver', [0, 0, h + 0.00025]))],
    frames: { top: { label: '正極端', ...at(0, 0, h) }, bottom: { label: '負極端', ...at(0, 0, 0, FACE.bottom) }, side: { label: '側面', ...at(r, 0, h / 2, FACE.front) } },
    mate: at(0, 0, 0),
    pins: [
      { name: '+', role: 'source', volts: s.full, typical: s.voltage, needs: false, color: '#c8322b', pos: [0, 0, h + 0.0005], dir: [0, 0, 1] },
      { name: '-', label: '−', role: 'gnd', color: '#1c1f1e', pos: [r, 0, 0.002], dir: [1, 0, 0] },
    ] as Pin[],
  });
}

export const EXTRA: Record<string, PartType> = {
  motor37x19: motor37({ model: '4751', ratio: 18.75, ratioText: '19:1', length: 0.068, mass: 0.2, rpm: 530, stall: 8.5, cpr: 1200, tiers: T37 }),
  motor37x70: motor37({ model: '4754', ratio: 70, ratioText: '70:1', length: 0.07, mass: 0.205, rpm: 150, stall: 27, cpr: 4480, tiers: T37 }),
  motor37x100: motor37({ model: '4755', ratio: 102.08, ratioText: '100:1', length: 0.0725, mass: 0.21, rpm: 100, stall: 34, cpr: 6533, tiers: T37 }),
  motor37x131: motor37({ model: '4756', ratio: 131.25, ratioText: '131:1', length: 0.0725, mass: 0.21, rpm: 76, stall: 45, cpr: 8400, tiers: T37 }),
  motor25x34: motor25({ model: '4844', ratio: 34.014, ratioText: '34:1', length: 0.067, mass: 0.101, rpm: 300, stall: 11, cpr: 1632.67, tiers: T25 }),
  motor25x47: motor25({ model: '4845', ratio: 46.85, ratioText: '47:1', length: 0.067, mass: 0.101, rpm: 220, stall: 15, cpr: 2248.86, tiers: [[1, 56.95], [5, 52.39]] }),
  motor25x75: motor25({ model: '4846', ratio: 74.83, ratioText: '75:1', length: 0.069, mass: 0.104, rpm: 130, stall: 22, cpr: 3591.84, tiers: T25 }),
  motor25x99: motor25({ model: '4847', ratio: 98.78, ratioText: '99:1', length: 0.069, mass: 0.104, rpm: 100, stall: 29, cpr: 4741.44, tiers: T25 }),

  fs90: {
    name: 'PWM 微型伺服 FS90', group: '馬達', model: 'Feetech FS90-C（Pololu 2818）', device: 'pwmServo', desc: '6 V 時 1.5 kg·cm、0.10 秒轉 60°，9 g。轉角約 120°，適合小夾爪、感測器擺頭。',
    limits: PWM_LIMITS + '軸心位置為示意。Pololu 自測堵轉 0.6 A，比規格書 0.8 A 低。', design: limits(60, 60),
    spec: {
      ...servoSpec({ volts: 6, sec60: 0.1, i0: 0.12, is: 0.8, stall: 1.5, idle: 0.006, mass: 0.009, src: FS90 }),
      armature: d('換算到輸出軸的轉子慣量', 0.0008, 'kg·m²', { tol: { rel: 0.6 }, note: '微型有刷馬達的量級，減速比原廠沒有公開' }), full: d('出全力所需的角度誤差', 0.1, 'rad', { tol: { range: [0.05, 0.2] } }),
      usPerRad: b('每弧度脈寬', US_120, 'µs/rad', FS90 + '：900–2100 µs 對應 120°'),
      ...windings({ rwh: 10, rha: 40, tauW: 6, tauH: 150, tmax: 80, tmaxNote: '原廠只標運行環境 −15–70 °C，沒有繞組上限' }),
    },
    price: usd('https://www.pololu.com/product/2818', [[1, 8.4], [5, 7.9]]),
    build: boxServo(0.0232, 0.0125, 0.0227, 0.0057, 0.0024, 4.8, 6, false),
  },
  fs5106b: {
    name: 'PWM 伺服 FS5106B', group: '馬達', model: 'Feetech FS5106B（Pololu 3425）', device: 'pwmServo', desc: '6 V 時 6 kg·cm、0.105 秒轉 60°，標準尺寸、塑膠齒輪。500–2500 µs 約 180°。',
    limits: PWM_LIMITS + 'Pololu 頁面的速度（0.11 s/60°）與規格書略有不同，採規格書。', design: limits(90, 90),
    spec: {
      ...servoSpec({ volts: 6, sec60: 0.105, i0: 0.16, is: 2.2, stall: 6, idle: 0.006, mass: 0.0415, src: FS5106 }),
      continuous: b('額定扭力', 2 * KGCM, 'N·m', FS5106), armature: d('換算到輸出軸的轉子慣量', 0.008, 'kg·m²', { tol: { rel: 0.6 }, note: '130 級鐵芯馬達轉子慣量約 1–5×10⁻⁷ kg·m² × 減速比 210²（規格書）' }),
      full: d('出全力所需的角度誤差', 0.1, 'rad', { tol: { range: [0.05, 0.2] } }), usPerRad: b('每弧度脈寬', US_180, 'µs/rad', FS5106 + '：500–2500 µs 對應 180°±5°'),
      ...windings({ rwh: 6, rha: 22, tauW: 10, tauH: 300, tmax: 80, tmaxNote: '原廠只標運行環境 −20–60 °C，沒有繞組上限' }),
    },
    price: usd('https://www.pololu.com/product/3425', [[1, 22.58], [5, 21.23]]),
    build: boxServo(0.04015, 0.02015, 0.0372, 0.01003, 0.00295, 4, 8.4, false),
  },
  ft5313m: {
    name: 'PWM 伺服 FT5313M', group: '馬達', model: 'Feetech FT5313M（Pololu 3428）', device: 'pwmServo', desc: '6 V 時 13.8 kg·cm、0.103 秒轉 60°，金屬齒輪、空心杯馬達。轉角約 120°。',
    limits: PWM_LIMITS + 'Pololu 自測瞬間電流可超過 4 A，比規格書堵轉 1.8 A 大；1.8 A 和堵轉扭力兜不起來，模擬改用反推的約 2.9 A（C 級），供電要留餘量。軸心位置為示意。', design: limits(60, 100),
    spec: {
      ...servoSpec({ volts: 6, sec60: 0.103, i0: 0.3, is: 1.8, stall: 13.8, idle: 0.006, mass: 0.06, src: FT5313 }),
      armature: d('換算到輸出軸的轉子慣量', 0.005, 'kg·m²', { tol: { rel: 0.6 }, note: '空心杯馬達轉子較輕；減速比原廠沒有公開' }), full: d('出全力所需的角度誤差', 0.1, 'rad', { tol: { range: [0.05, 0.2] } }),
      usPerRad: b('每弧度脈寬', US_120, 'µs/rad', FT5313 + '：900–2100 µs 對應 120°'),
      ...windings({ rwh: 6, rha: 22, tauW: 8, tauH: 300, tmax: 80, tmaxNote: '原廠只標運行環境 −15–70 °C，沒有繞組上限' }),
    },
    price: usd('https://www.pololu.com/product/3428', [[1, 79.17], [5, 74.42]]),
    build: boxServo(0.0405, 0.0205, 0.038, 0.0102, 0.00295, 4.8, 6, false),
  },
  ft5121m: {
    name: 'PWM 伺服 FT5121M（7.4 V）', group: '馬達', model: 'Feetech FT5121M（Pololu 3427）', device: 'pwmServo', desc: '7.4 V 時 20.5 kg·cm、0.12 秒轉 60°，金屬齒輪。可直接用 2S 鋰電。轉角約 120°。',
    limits: PWM_LIMITS + 'Pololu 自測瞬間電流可超過 5 A，比規格書堵轉 1.8 A 大；1.8 A 和堵轉扭力兜不起來，模擬改用反推的堵轉電流（C 級），供電要留餘量。軸心位置為示意。', design: limits(60, 100),
    spec: {
      ...servoSpec({ volts: 7.4, sec60: 0.12, i0: 0.26, is: 1.8, stall: 20.5, idle: 0.006, mass: 0.06, src: FT5121 }),
      armature: d('換算到輸出軸的轉子慣量', 0.008, 'kg·m²', { tol: { rel: 0.6 }, note: '空心杯馬達；減速比原廠沒有公開' }), full: d('出全力所需的角度誤差', 0.1, 'rad', { tol: { range: [0.05, 0.2] } }),
      usPerRad: b('每弧度脈寬', US_120, 'µs/rad', FT5121 + '：900–2100 µs 對應 120°'),
      ...windings({ rwh: 6, rha: 22, tauW: 8, tauH: 300, tmax: 80, tmaxNote: '原廠只標運行環境 −15–70 °C，沒有繞組上限' }),
    },
    price: usd('https://www.pololu.com/product/3427', [[1, 80.81], [5, 75.96]]),
    build: boxServo(0.0405, 0.0205, 0.038, 0.0102, 0.00295, 6, 7.4, false),
  },

  sts3250: {
    name: '匯流排伺服 STS3250（12 V）', group: '馬達', model: 'Feetech STS3250（ST-3250-C001）', device: 'busServo', desc: '12 V 時堵轉 50 kg·cm、額定 16 kg·cm、0.133 秒轉 60°。可讀回角度、電流、溫度，適合人形的腿。',
    limits: STS_NOTE + '外形尺寸與 STS3215 相同（45.22×24.72×35 mm），雙軸畫法沿用 STS3215；轉子慣量、位置增益、熱阻是假設值。', design: { ...busId, ...limits(90, 180) },
    spec: {
      volts: b('額定電壓', 12, 'V', STS3250), noLoadSpeed: b('空載轉速', (60 * DEG) / 0.133, 'rad/s', STS3250, { tol: { rel: 0.1 }, note: '0.133 秒轉 60°；±10% 是我方假設' }),
      noLoadCurrent: b('空載電流', 0.28, 'A', STS3250, { tol: { rel: 0.3 } }), stallCurrent: b('堵轉電流', 4.2, 'A', STS3250, { tol: { rel: 0.1 }, critical: true }),
      torquePerAmp: c('每安培輸出扭力', (50 * KGCM) / (4.2 - 0.28), 'N·m/A', `堵轉扭力 50 kg·cm ÷（堵轉電流 − 空載電流），${STS3250}`, { tol: { rel: 0.15 }, critical: true }),
      friction: c('摩擦扭力', ((50 * KGCM) / (4.2 - 0.28)) * 0.28, 'N·m', '空載電流 × 每安培扭力', { tol: { rel: 0.5 }, critical: true }),
      armature: d('換算到輸出軸的轉子慣量', 0.04, 'kg·m²', { tol: { rel: 0.5 }, note: '參考 STS3215 辨識值 0.028 的量級，扭力較大故取大一些' }),
      full: d('出全力所需的角度誤差', 0.15, 'rad', { tol: { range: [0.08, 0.25] }, critical: true, note: '位置增益 P=32 時；原廠沒有公開迴路換算' }),
      mass: b('重量', 0.0745, 'kg', STS3250, { tol: { range: [0.0735, 0.0755] }, note: '原廠標 74.5 ± 1 g' }), continuous: b('額定扭力', 16 * KGCM, 'N·m', STS3250),
      idle: d('待機電流', 0.006, 'A', { note: '原廠沒有標示；沿用 STS3215 7.4 V 版的 6 mA' }),
      ...busCommon('原廠頁沒有標示；沿用 STS3215 出廠暫存器的 70 °C'),
    },
    price: null,
    build: ({ d: p, s }) => ({
      shapes: [
        box([0.0295, 0.02472, 0.032], 'black', [-0.02038, 0, 0]), box([0.01572, 0.02472, 0.029], 'black', [0.002235, 0, 0]),
        cyl(0.009975, 0.0025, 'silver', [0, 0, 0.01785], { moving: true, weight: 2 }), cyl(0.0045, 0.0021, 'silver', [0, 0, 0.01555], { moving: true, weight: 2 }),
        cyl(0.009975, 0.0021, 'silver', [0, 0, -0.01755], { moving: true, weight: 2 }), cyl(0.003, 0.002, 'silver', [0, 0, -0.0155], { moving: true, weight: 2 }),
      ],
      frames: {
        horn: { label: '輸出盤', ...at(0, 0, 0.0191), moving: true }, idler: { label: '副盤', ...at(0, 0, -0.0186, FACE.bottom), moving: true }, axis: { label: '輸出中心', ...at(0, 0, 0), moving: true },
        back: { label: '殼尾端', ...at(-0.03513, 0, 0, FACE.back) }, front: { label: '殼前端', ...at(0.0101, 0, 0, FACE.front) }, left: { label: '殼左側', ...at(-0.0125, 0.01236, 0, FACE.left) }, right: { label: '殼右側', ...at(-0.0125, -0.01236, 0, FACE.right) },
        top: { label: '殼上面', ...at(-0.0204, 0, 0.016) }, bottom: { label: '殼下面', ...at(-0.0204, 0, -0.016, FACE.bottom) },
      },
      mate: at(-0.03513, 0, 0, FACE.front),
      joint: hinge({ range: [p.lo, p.hi], friction: s.friction, armature: s.armature }),
      pins: servoPins((i) => [-0.0125, (i - 1) * 0.0025, -0.016], [0, 0, -1], 6, 12, true),
    }),
  },
  sts3046: {
    name: '匯流排伺服 STS3046（7.4 V）', group: '馬達', model: 'Feetech STS3046（ST-3046-C001）', device: 'busServo', desc: '7.4 V 時堵轉 40 kg·cm、額定 13.3 kg·cm、0.22 秒轉 60°，單軸、鋼齒。用 2S 鋰電供電。',
    limits: STS_NOTE + '原廠列表頁寫 40 kg·cm @6 V、詳細頁寫 @7.4 V，採詳細頁。外形為標準伺服簡化，軸心位置為示意；轉子慣量、位置增益、熱阻是假設值。', design: { ...busId, ...limits(90, 180) },
    spec: {
      volts: b('額定電壓', 7.4, 'V', STS3046), noLoadSpeed: b('空載轉速', (60 * DEG) / 0.22, 'rad/s', STS3046, { tol: { rel: 0.1 }, note: '0.22 秒轉 60°；±10% 是我方假設' }),
      noLoadCurrent: b('空載電流', 0.3, 'A', STS3046, { tol: { rel: 0.3 } }), stallCurrent: b('堵轉電流', 3.1, 'A', STS3046, { tol: { rel: 0.1 }, critical: true }),
      torquePerAmp: c('每安培輸出扭力', (40 * KGCM) / (3.1 - 0.3), 'N·m/A', `堵轉扭力 40 kg·cm ÷（堵轉電流 − 空載電流），${STS3046}`, { tol: { rel: 0.15 }, critical: true }),
      friction: c('摩擦扭力', ((40 * KGCM) / (3.1 - 0.3)) * 0.3, 'N·m', '空載電流 × 每安培扭力', { tol: { rel: 0.5 }, critical: true }),
      armature: d('換算到輸出軸的轉子慣量', 0.035, 'kg·m²', { tol: { rel: 0.5 }, note: '參考 STS3215 辨識值 0.028 的量級' }),
      full: d('出全力所需的角度誤差', 0.15, 'rad', { tol: { range: [0.08, 0.25] }, critical: true, note: '位置增益 P=32 時；原廠沒有公開迴路換算' }),
      mass: b('重量', 0.089, 'kg', STS3046, { tol: { range: [0.088, 0.09] }, note: '原廠標 89 ± 1 g' }), continuous: b('額定扭力', 13.3 * KGCM, 'N·m', STS3046),
      idle: d('待機電流', 0.006, 'A', { note: '原廠沒有標示；沿用 STS3215 7.4 V 版的 6 mA' }),
      ...busCommon('原廠頁沒有標示；沿用 STS3215 出廠暫存器的 70 °C'),
    },
    price: null,
    build: boxServo(0.04, 0.02, 0.04305, 0.01, 0.003, 6, 7.4, true),
  },
  st3020: {
    name: '匯流排伺服 ST3020（12 V）', group: '馬達', model: 'Waveshare ST3020', device: 'busServo', desc: '12 V 時堵轉 25 kg·cm、60 rpm，6–14 V 寬電壓。可讀回角度、電流、溫度。',
    limits: STS_NOTE + 'Waveshare 範例程式使用 SMS_STS 協定。外形為標準伺服簡化，軸心位置為示意；轉子慣量、位置增益、熱阻是假設值；原廠沒有額定扭力。', design: { ...busId, ...limits(90, 180) },
    spec: {
      volts: b('額定電壓', 12, 'V', ST3020, { note: '原廠建議 12 V' }), noLoadSpeed: b('空載轉速', 60 * RPM, 'rad/s', ST3020, { tol: { rel: 0.1 }, note: '0.167 秒轉 60°（60 rpm）；±10% 是我方假設' }),
      noLoadCurrent: b('空載電流', 0.2, 'A', ST3020, { tol: { rel: 0.3 }, note: '原廠欄位名稱是「Load Current」，當成空載電流' }), stallCurrent: b('堵轉電流', 2.7, 'A', ST3020, { tol: { rel: 0.1 }, critical: true }),
      torquePerAmp: c('每安培輸出扭力', (25 * KGCM) / (2.7 - 0.2), 'N·m/A', `堵轉扭力 25 kg·cm ÷（堵轉電流 − 空載電流），${ST3020}`, { tol: { rel: 0.15 }, critical: true }),
      friction: c('摩擦扭力', ((25 * KGCM) / (2.7 - 0.2)) * 0.2, 'N·m', '空載電流 × 每安培扭力', { tol: { rel: 0.5 }, critical: true }),
      armature: d('換算到輸出軸的轉子慣量', 0.028, 'kg·m²', { tol: { rel: 0.5 }, note: '沿用 STS3215 辨識值' }),
      full: d('出全力所需的角度誤差', 0.15, 'rad', { tol: { range: [0.08, 0.25] }, critical: true, note: '位置增益 P=32 時；原廠沒有公開迴路換算' }),
      mass: c('重量', 0.097, 'kg', 'https://www.waveshare.com/st3020-servo.htm 商品頁', { tol: { rel: 0.05 }, note: '網頁擷取時這一行不是逐字讀到，需再對照' }),
      idle: d('待機電流', 0.006, 'A', { note: '原廠沒有標示；沿用 STS3215 7.4 V 版的 6 mA' }),
      ...busCommon('原廠沒有標示；沿用 STS3215 出廠暫存器的 70 °C'),
    },
    price: usd('https://www.waveshare.com/st3020-servo.htm', [[1, 19.99]]),
    build: boxServo(0.0402, 0.0202, 0.04, 0.01, 0.003, 6, 14, true),
  },

  p45b: {
    name: '鋰離子電芯 21700 4.5 Ah', group: '電源', model: 'Molicel INR-21700-P45B', device: 'battery', desc: '標稱 3.6 V、最大放電 45 A。單顆用，或串幾顆疊出需要的電壓。',
    limits: '電壓不會隨電量下降；沒有保護板，要另外加 BMS；串聯時每顆分開放、各自接線。', design: {},
    spec: {
      voltage: b('開路電壓', 3.6, 'V', P45B + '；標稱', { tol: { range: [3.0, 4.2] }, critical: true, note: '範圍涵蓋快沒電到充飽，上下限見充飽電壓的說明' }),
      full: c('充飽電壓', 4.2, 'V', LION),
      resistance: c('電芯與連接片內阻', 0.02, 'Ω', 'https://www.molicel.com/inr-21700-p45b/ ：最大內阻 13.8 mΩ（DCIR 10 A／10 s），加鎳片與線路估 6 mΩ', { tol: { range: [0.012, 0.03] }, critical: true }),
      capacity: b('容量（典型）', 4.5, 'Ah', P45B, { tol: { rel: 0.05 } }), usable: d('可用電量比例', 0.8, '', { tol: { range: [0.7, 0.9] } }),
      mass: b('重量（最大）', 0.069, 'kg', P45B, { tol: { range: [0.067, 0.069] } }), maxCurrent: b('最大連續放電電流', 45, 'A', P45B),
      ...cell({ mass: 0.069, rth: 18, tmax: 60 }),
    },
    price: null,
    build: cylCell(0.0108, 0.0702),
  },
  p28a: {
    name: '鋰離子電芯 18650 2.8 Ah', group: '電源', model: 'Molicel INR-18650-P28A', device: 'battery', desc: '標稱 3.6 V、最大放電 35 A。單顆用，或串幾顆疊出需要的電壓。',
    limits: '電壓不會隨電量下降；沒有保護板，要另外加 BMS；內阻原廠產品頁沒有標示。', design: {},
    spec: {
      voltage: b('開路電壓', 3.6, 'V', P28A + '；標稱', { tol: { range: [3.0, 4.2] }, critical: true, note: '範圍涵蓋快沒電到充飽' }),
      full: c('充飽電壓', 4.2, 'V', LION),
      resistance: d('電芯與連接片內阻', 0.025, 'Ω', { tol: { range: [0.015, 0.04] }, critical: true, note: '原廠產品頁沒有標示；同級高放電 18650 常見 15–20 mΩ，再加連接片' }),
      capacity: b('容量（典型）', 2.8, 'Ah', P28A, { tol: { rel: 0.05 } }), usable: d('可用電量比例', 0.8, '', { tol: { range: [0.7, 0.9] } }),
      mass: b('重量（最大）', 0.046, 'kg', P28A, { tol: { range: [0.044, 0.046] } }), maxCurrent: b('最大連續放電電流', 35, 'A', P28A),
      ...cell({ mass: 0.046, rth: 23, tmax: 60 }),
    },
    price: null,
    build: cylCell(0.0093, 0.0652),
  },
};
