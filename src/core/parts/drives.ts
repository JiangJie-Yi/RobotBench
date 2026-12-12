/** 馬達、伺服、引擎、變速箱 */
import { at, DEG, type Vec3 } from '../math.ts';
import { on, type Param } from '../param.ts';
import { box, cyl, decor, type Shape } from '../shapes.ts';
import { FACE, faces, hinge, mm, type Field, type Pin, type PartType } from '../types.ts';
import { windings } from '../thermal.ts';

const old = on('2026-12-10'), { b, c, d } = on('2026-12-11');
export const KGCM = 0.0980665;
const RPM = Math.PI / 30;

// ── 有刷直流減速馬達（數值都換算到輸出軸）
/** 線色依 Pololu 產品頁 */
export const LEADS = [['M1', '馬達（紅）', '#c8322b'], ['M2', '馬達（黑）', '#1c1f1e'], ['VCC', '編碼器 VCC（藍）', '#2b62b8'], ['GND', '編碼器 GND（綠）', '#2e8b4f'], ['A', '編碼器 A（黃）', '#d9b021'], ['B', '編碼器 B（白）', '#f3f1ea']] as const;
const PLUG = { x: 0.0085, pitch: 0.00254, z: 0.0026 };
/** 六芯接頭固定在馬達側面靠尾端 */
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
const M25 = 'https://www.pololu.com/product/4843', M25P = 'https://www.pololu.com/file/0J1829/pololu-25d-metal-gearmotors-rev-2-0.pdf 第 46 頁';
const PER_AMP = (KGCM / 10) / 0.065;
const POLARITY = '紅黑線極性與轉向的對應、編碼器 A、B 的先後是假設，原廠沒有標示。不算背隙與電感；升溫的熱阻是假設值。';

function motor37(model: string, ratio: number, length: number, mass: number, rpm: number, stall: number): PartType {
  const S = `https://www.pololu.com/product/${model}/specs`, perAmp = (stall * KGCM) / (5.5 - 0.2);
  return {
    name: `37D 減速馬達 ${ratio}:1`, group: '馬達', model: `Pololu ${model}`, device: 'dcmotor', desc: `12 V 有刷馬達，空載 ${rpm} rpm、堵轉 ${stall} kg·cm，含編碼器。`, limits: POLARITY + '齒輪箱長度為示意。',
    design: {}, price: null,
    spec: {
      volts: b('額定電壓', 12, 'V', S), noLoadSpeed: b('空載轉速', rpm * RPM, 'rad/s', S, { tol: { rel: 0.2 }, critical: true, note: `${rpm} rpm；公差沿用同廠 25D 的 ±20%` }),
      noLoadCurrent: b('空載電流', 0.2, 'A', S, { tol: { rel: 0.5 } }), stallCurrent: b('堵轉電流（外插）', 5.5, 'A', S, { tol: { rel: 0.1 }, critical: true }),
      torquePerAmp: c('每安培輸出扭力', perAmp, 'N·m/A', `堵轉扭力 ÷（堵轉電流 − 空載電流），${S}`, { tol: { rel: 0.1 }, critical: true }),
      friction: c('齒輪箱與電刷摩擦', perAmp * 0.2, 'N·m', `空載電流 × 每安培扭力，${S}`, { tol: { rel: 0.5 }, critical: true }),
      rotorInertia: d('轉子慣量（馬達軸）', 3e-6, 'kg·m²', { tol: { range: [1.5e-6, 6e-6] }, critical: true }),
      ratio: b('減速比', ratio, ':1', S), cpr: c('編碼器每輸出軸轉計數（4 倍頻）', 64 * ratio, 'count/rev', `馬達軸 64 CPR × 減速比，${S}`), mass: b('重量', mass, 'kg', S, { tol: { rel: 0.03 } }),
      continuous: b('連續扭力上限', 10 * KGCM, 'N·m', 'https://www.pololu.com/product/4753', { note: '原廠對 37D 系列建議 10 kg·cm' }), peak: b('瞬間扭力上限', 25 * KGCM, 'N·m', 'https://www.pololu.com/product/4753'),
      ...windings({ rwh: 3, rha: 9, tauW: 20, tauH: 700, tmax: 100 }),
    },
    build: ({ s }) => ({ ...motorBody(0.0185, length, 0.026, 0.003, 0.016), joint: hinge({ friction: s.friction, armature: s.rotorInertia * s.ratio ** 2 }) }),
  };
}

// ── 伺服：馬達方程式外面包一層位置迴路
const servoPins = (pos: (i: number) => Vec3, dir: Vec3, min: number, max: number, bus: boolean): Pin[] => [
  { name: 'GND', role: 'gnd', color: '#1c1f1e', pos: pos(0), dir }, { name: 'V+', role: 'supply', min, max, color: '#c8322b', pos: pos(1), dir },
  bus ? { name: 'DATA', label: '匯流排 DATA', role: 'bus', color: '#3a6fc8', pos: pos(2), dir } : { name: 'SIG', label: '控制訊號', role: 'in', color: '#e0a52b', pos: pos(2), dir },
];
const servoLimits: Record<string, Field> = { lo: { label: '最小角度', unit: '°', value: -90 * DEG, min: -180 * DEG, max: 0 }, hi: { label: '最大角度', unit: '°', value: 90 * DEG, min: 0, max: 180 * DEG } };
const STS = 'https://docs.waveshare.com/ST3215_Servo', FS = 'https://www.pololu.com/product/3426/specs';

// ── 引擎
type Plain = { name: string; label?: string; role: string; min?: number; max?: number; volts?: number; color?: string };
const row = (pins: Plain[], pos: (i: number) => Vec3, dir: Vec3) => pins.map((q, i) => ({ ...q, pos: pos(i), dir }) as Pin);
const V12: Plain[] = [{ name: '12V', role: 'supply', min: 9, max: 15, color: '#c8322b' }, { name: 'GND', role: 'gnd', color: '#1c1f1e' }];
const enginePins = (p: Vec3) => row([
  ...V12, { name: 'THR', label: '油門（脈寬 1000–2000 µs）', role: 'in' }, { name: 'IGN', label: '點火（高電位＝開）', role: 'in' }, { name: 'START', label: '起動馬達（高電位＝轉）', role: 'in' }, { name: 'RPM', label: '轉速脈衝', role: 'out', volts: 3.3 },
], (i) => [p[0], p[1], p[2] + i * 0.01], [0, -1, 0]);
const IFACE = '油門、點火、起動、轉速訊號假設已整理成 ESP32 能直接接的介面；真實引擎要自己加油門伺服、繼電器與轉速感測器。';
const engineCommon = (torque: number, rpm: number, amps: number): Record<string, Param> => ({
  crankSpeed: d('能著火的最低轉速', 180 * RPM, 'rad/s'), starterTorque: d('起動馬達堵轉扭力（曲軸端）', torque, 'N·m'), starterSpeed: d('起動馬達空載轉速（曲軸端）', rpm * RPM, 'rad/s'), starterCurrent: d('起動馬達堵轉電流', amps, 'A'),
  lag: d('進氣延遲時間常數', 0.12, 's', { tol: { rel: 0.4 } }),
});
const EPA = 'https://www.epa.gov/sites/default/files/2017-01/documents/process-gen-engine-fuel-consumption-map-toyota-tnga.pdf';
const GX = 'https://cdn.honda.co.za/pub/general/gx200/brochure/GX200.pdf';

const gearPins = (p: Vec3) => row([
  ...V12, { name: 'CLT', label: '離合器（1000 分離、2000 接合）', role: 'in' }, { name: 'SEL', label: '選檔（1000 倒、1100 空、1200 一檔…）', role: 'in' },
], (i) => [p[0], p[1], p[2] + i * 0.012], [0, -1, 0]);
const gearSpec = (capacity: number, mass: number): Record<string, Param> => ({
  capacity: d('離合器最大傳遞扭力', capacity, 'N·m', { tol: { rel: 0.15 }, critical: true }), clutchTime: d('離合器致動器走完全程', 0.3, 's'), shiftTime: d('換檔時間', 0.4, 's'),
  efficiency: d('齒輪傳動效率', 0.95, '', { tol: { range: [0.92, 0.97] } }), mass: d('重量', mass, 'kg', { tol: { rel: 0.2 } }),
});
const MX5 = '2019 MX-5 規格表（https://www.mazdausa.com/siteassets/pdf/owners-optimized/2019/mx-5-miata-st/2019_mazda_mx5_features_specs.pdf）';

export const DRIVES: Record<string, PartType> = {
  motor25: {
    name: '25D 減速馬達 20.4:1', group: '馬達', model: 'Pololu 4843', device: 'dcmotor', desc: '12 V 有刷馬達，空載 500 rpm，含編碼器。', limits: POLARITY,
    design: {},
    spec: {
      volts: old.b('額定電壓', 12, 'V', M25),
      noLoadSpeed: old.b('空載轉速', 500 * RPM, 'rad/s', M25, { tol: { rel: 0.2 }, critical: true, note: '500 rpm，原廠標示 ±20%' }),
      noLoadCurrent: old.b('空載電流', 0.22, 'A', M25P, { tol: { rel: 0.5 }, note: '規格書圖表 0.22 A，產品頁寫 0.30 A（±50%），兩者不一致，待實測' }),
      stallCurrent: old.b('堵轉電流（外插）', 5, 'A', M25, { tol: { rel: 0.1 }, critical: true, note: '原廠註明為理論外插值；±10% 公差是我方假設' }),
      torquePerAmp: old.b('每安培輸出扭力', PER_AMP, 'N·m/A', M25P, { tol: { rel: 0.1 }, critical: true, note: '電流曲線 I = 0.15 + 0.065·τ（kg·mm）的斜率，已含齒輪箱損失' }),
      friction: old.c('齒輪箱與電刷摩擦', 0.15 * PER_AMP, 'N·m', '由同一電流曲線的截距 0.15 A 推算', { tol: { rel: 0.5 }, critical: true }),
      rotorInertia: old.d('轉子慣量（馬達軸）', 8e-7, 'kg·m²', { tol: { range: [4e-7, 1.6e-6] }, critical: true, note: '乘上減速比平方後，比輪子本身的慣量大得多' }),
      ratio: old.b('減速比', (22 * 22 * 22 * 23) / 12000, ':1', M25), cpr: old.b('編碼器每輸出軸轉計數（4 倍頻）', 979.62, 'count/rev', M25),
      mass: old.b('重量', 0.098, 'kg', M25 + '/specs', { tol: { rel: 0.03 } }), continuous: old.b('連續扭力上限', 4 * KGCM, 'N·m', M25, { note: '4 kg·cm，原廠建議' }), ...windings({ rwh: 5, rha: 16, tauW: 12, tauH: 420, tmax: 100 }),
    },
    price: { currency: 'USD', tiers: [[1, 56.95], [5, 52.39], [25, 48.2], [100, 44.35]], pack: 1, source: M25, date: '2026-12-10' },
    build: ({ s }) => ({ ...motorBody(0.0125, 0.065, 0.021, 0.002, 0.0125), joint: hinge({ friction: s.friction, armature: s.rotorInertia * s.ratio ** 2 }) }),
  },
  motor37x30: motor37('4752', 30, 0.068, 0.2, 330, 14),
  motor37x50: motor37('4753', 50, 0.07, 0.205, 200, 21),

  sts3215: {
    name: '匯流排伺服 STS3215（12 V）', group: '馬達', model: 'Feetech STS3215 1:345', device: 'busServo', desc: '堵轉 30 kg·cm、45 rpm，一條線串很多顆，可讀回角度、電流、溫度。適合手臂和小型人形。',
    limits: '外形與軸心位置依 Feetech 尺寸圖（2020-04-10）；位置迴路的增益是推估值；不算背隙（原廠 ≤0.5°）；升溫的熱阻是假設值。',
    design: { id: { label: '匯流排 ID', unit: '', value: 1, min: 1, max: 253, int: true }, ...servoLimits },
    spec: {
      volts: b('額定電壓', 12, 'V', STS), noLoadSpeed: b('空載轉速', 45 * RPM, 'rad/s', STS, { tol: { rel: 0.1 }, note: '45 rpm；±10% 依同系列規格書' }),
      noLoadCurrent: b('空載電流', 0.2, 'A', STS, { note: 'DFRobot 標 180 mA', tol: { rel: 0.1 } }), stallCurrent: b('堵轉電流', 2.7, 'A', STS, { tol: { rel: 0.1 }, critical: true }),
      torquePerAmp: b('每安培輸出扭力', 11 * KGCM, 'N·m/A', STS, { tol: { rel: 0.1 }, critical: true, note: '第三方辨識模型（Rhoban/bam）得到約兩倍，這裡採保守的原廠值' }),
      friction: c('摩擦扭力', 0.2, 'N·m', 'https://github.com/Rhoban/bam 辨識值 0.2，和空載電流推算的 0.22 相符', { tol: { rel: 0.5 }, critical: true }),
      armature: c('換算到輸出軸的轉子慣量', 0.028, 'kg·m²', 'https://github.com/Rhoban/bam feetech_sts3215_12V 辨識值', { tol: { rel: 0.3 } }),
      full: d('出全力所需的角度誤差', 0.15, 'rad', { tol: { range: [0.08, 0.25] }, critical: true, note: '位置增益 P=32 時；原廠沒有公開迴路換算' }),
      mass: d('重量', 0.055, 'kg', { tol: { rel: 0.05 }, note: `所引的 Waveshare 頁（${STS}）沒有寫重量；55 g 待向原廠確認` }), continuous: b('額定扭力', 10 * KGCM, 'N·m', STS), ...windings({ rwh: 6, rha: 20, tauW: 12, tauH: 300, tmax: 70, sensor: true, tmaxGrade: 'C', tmaxSrc: '同系列推定：STS3215 C044 版（5–8.4 V、1:191）產品規格書，不是這顆 12 V 1:345 版（https://akizukidenshi.com/goodsaffix/ST-3215-C044%20SEPC.pdf）：超過 70 °C 關掉扭力輸出', tmaxNote: '暫存器 13 的出廠值也是 70 °C；感測器裝在殼內，不是繞組本身' }), idle: c('待機電流', 0.006, 'A', 'Feetech STS3215 7.4 V 版規格書；12 V 版未查到'),
    },
    price: null,
    build: ({ d: p, s }) => ({
      shapes: [
        box([0.0295, 0.02473, 0.032], 'black', [-0.02038, 0, 0]), box([0.01573, 0.02473, 0.029], 'black', [0.002235, 0, 0]), decor(box([0.018, 0.014, 0.0003], 'chip', [-0.023, 0, 0.016])),
        cyl(0.009975, 0.0025, 'silver', [0, 0, 0.01785], { moving: true, weight: 2 }), cyl(0.0045, 0.0021, 'silver', [0, 0, 0.01555], { moving: true, weight: 2 }),
        cyl(0.009975, 0.0021, 'silver', [0, 0, -0.01755], { moving: true, weight: 2 }), cyl(0.003, 0.002, 'silver', [0, 0, -0.0155], { moving: true, weight: 2 }),
        ...[0, 1, 2, 3].flatMap((i) => [0.0191, -0.0186].map((z) => decor(cyl(0.0012, 0.0003, 'chip', [Math.cos((i * Math.PI) / 2) * 0.007, Math.sin((i * Math.PI) / 2) * 0.007, z], { moving: true })))),
      ],
      frames: {
        horn: { label: '輸出盤', ...at(0, 0, 0.0191), moving: true }, idler: { label: '副盤', ...at(0, 0, -0.0186, FACE.bottom), moving: true }, axis: { label: '輸出中心', ...at(0, 0, 0), moving: true },
        back: { label: '殼尾端', ...at(-0.03513, 0, 0, FACE.back) }, front: { label: '殼前端', ...at(0.0101, 0, 0, FACE.front) }, left: { label: '殼左側', ...at(-0.0125, 0.012365, 0, FACE.left) }, right: { label: '殼右側', ...at(-0.0125, -0.012365, 0, FACE.right) },
        top: { label: '殼上面', ...at(-0.0204, 0, 0.016) }, bottom: { label: '殼下面', ...at(-0.0204, 0, -0.016, FACE.bottom) },
      },
      mate: at(-0.03513, 0, 0, FACE.front),
      joint: hinge({ range: [p.lo, p.hi], friction: s.friction, armature: s.armature }),
      pins: servoPins((i) => [-0.0125, (i - 1) * 0.0025, -0.016], [0, 0, -1], 6, 12.6, true),
    }),
  },
  fs5115: {
    name: 'PWM 伺服 FS5115M', group: '馬達', model: 'Feetech FS5115M（Pololu 3426）', device: 'pwmServo', desc: '6 V 時 15.5 kg·cm、0.2 秒轉 60°。用脈寬控制角度，沒有回授。', limits: '鎖附耳片沒有畫出；軸的位置用標準伺服常見值；位置迴路增益是推估值。',
    design: { ...servoLimits },
    spec: {
      volts: b('額定電壓', 6, 'V', FS), noLoadSpeed: b('空載轉速', (60 * DEG) / 0.2, 'rad/s', FS, { tol: { rel: 0.1 } }),
      noLoadCurrent: d('空載電流', 0.22, 'A'), stallCurrent: c('堵轉電流', 3, 'A', 'https://www.pololu.com/product/3426 ：6 V 時瞬間可能超過 3 A；另有經銷商標 1.7 A', { tol: { range: [1.7, 3.5] }, critical: true }),
      torquePerAmp: c('每安培輸出扭力', (15.5 * KGCM) / 2.78, 'N·m/A', '堵轉扭力 ÷（堵轉電流 − 空載電流）', { critical: true }), friction: c('摩擦扭力', (0.22 * 15.5 * KGCM) / 2.78, 'N·m', '空載電流 × 每安培扭力', { tol: { rel: 0.5 } }),
      armature: d('換算到輸出軸的轉子慣量', 0.008, 'kg·m²', { tol: { rel: 0.5 } }), full: d('出全力所需的角度誤差', 0.1, 'rad', { tol: { range: [0.05, 0.2] } }),
      mass: b('重量', 0.062, 'kg', FS), usPerRad: c('每弧度脈寬', 2000 / Math.PI, 'µs/rad', 'https://www.pololu.com/product/3426 ：500–2500 µs 約 180°'), idle: d('待機電流', 0.01, 'A'),
      ...windings({ rwh: 6, rha: 22, tauW: 10, tauH: 300, tmax: 80, tmaxNote: '原廠沒有標示，也沒有過熱保護；超過就當作會損壞' }),
    },
    price: null,
    build: ({ d: p, s }) => ({
      shapes: [box([0.0408, 0.0201, 0.0365], 'black', [-0.0104, 0, -0.01825]), cyl(0.003, 0.0025, 'brass', [0, 0, 0.00125], { moving: true }), cyl(0.01, 0.002, 'white', [0, 0, 0.0035], { moving: true, weight: 0.5 })],
      frames: { horn: { label: '輸出盤', ...at(0, 0, 0.0045), moving: true }, top: { label: '殼上面', ...at(-0.018, 0, 0) }, bottom: { label: '殼底', ...at(-0.0104, 0, -0.0365, FACE.bottom) }, left: { label: '殼左側', ...at(-0.0104, 0.01005, -0.018, FACE.left) }, right: { label: '殼右側', ...at(-0.0104, -0.01005, -0.018, FACE.right) }, back: { label: '殼尾端', ...at(-0.0308, 0, -0.018, FACE.back) } },
      mate: at(-0.0104, 0, -0.0365),
      joint: hinge({ range: [p.lo, p.hi], friction: s.friction, armature: s.armature }),
      pins: servoPins((i) => [-0.0308, (i - 1) * 0.00254, -0.03], [-1, 0, 0], 4.8, 6.2, false),
    }),
  },
  servo: {
    name: '自訂伺服關節', group: '馬達', device: 'pwmServo', desc: '自己填扭力、轉速、電流和尺寸，用脈寬控制角度。找到真實型號後，把數值換成規格書的並註明來源。', limits: '預設數值全部是假設，不代表任何買得到的產品。',
    design: { r: mm('外殼半徑', 35, 5, 500), h: mm('外殼長', 50, 5, 1000), ...servoLimits },
    spec: {
      volts: d('額定電壓', 12, 'V', { critical: true }), noLoadSpeed: d('空載轉速', 60 * RPM, 'rad/s', { critical: true, tol: { rel: 0.1 } }), noLoadCurrent: d('空載電流', 0.5, 'A'), stallCurrent: d('堵轉電流', 20, 'A', { critical: true, tol: { rel: 0.1 } }),
      torquePerAmp: d('每安培輸出扭力', 1, 'N·m/A', { critical: true, tol: { rel: 0.1 } }), friction: d('摩擦扭力', 0.5, 'N·m', { tol: { rel: 0.5 } }), armature: d('換算到輸出軸的轉子慣量', 0.05, 'kg·m²', { tol: { rel: 0.5 } }),
      full: d('出全力所需的角度誤差', 0.1, 'rad'), mass: d('重量', 0.8, 'kg', { tol: { rel: 0.1 } }), usPerRad: d('每弧度脈寬', 2000 / Math.PI, 'µs/rad'), minV: d('最低工作電壓', 10, 'V'), maxV: d('最高工作電壓', 15, 'V'), idle: d('待機電流', 0.05, 'A'),
      ...windings({ rwh: 1, rha: 3, tauW: 30, tauH: 900, tmax: 100 }),
    },
    price: null,
    build: ({ d: p, s }) => ({
      shapes: [cyl(p.r, p.h, 'black', [0, 0, -p.h / 2]), cyl(p.r * 0.8, p.h * 0.1, 'silver', [0, 0, p.h * 0.06], { moving: true })],
      frames: { horn: { label: '輸出盤', ...at(0, 0, p.h * 0.11), moving: true }, bottom: { label: '殼底', ...at(0, 0, -p.h, FACE.bottom) }, left: { label: '側面', ...at(0, p.r, -p.h / 2, FACE.left) }, back: { label: '側面（後）', ...at(-p.r, 0, -p.h / 2, FACE.back) } },
      mate: at(0, 0, -p.h),
      joint: hinge({ range: [p.lo, p.hi], friction: s.friction, armature: s.armature }),
      pins: servoPins((i) => [-p.r, (i - 1) * 0.00254, -p.h * 0.8], [-1, 0, 0], s.minV, s.maxV, false),
    }),
  },

  // ── 引擎：曲軸沿 z（輸出端），x 朝上
  gx200: {
    name: '單缸汽油引擎 GX200', group: '引擎與傳動', model: 'Honda GX200', device: 'engine', desc: '196 cm³、3600 rpm 淨馬力 4.1 kW、最大扭力 12.4 N·m，油箱在引擎上。適合卡丁車、工程載具。',
    limits: IFACE + '不算震動、排氣溫度與噪音。外形為簡化輪廓。',
    design: { fuel: { label: '油量', unit: '%', value: 0.5, min: 0, max: 1 } },
    spec: {
      inertia: d('曲軸與飛輪慣量', 0.01, 'kg·m²', { tol: { rel: 0.5 }, critical: true }), idle: d('怠速', 1400 * RPM, 'rad/s', { tol: { rel: 0.1 } }), stall: d('低於此轉速熄火', 700 * RPM, 'rad/s'),
      torqueScale: b('扭力倍率', 1, '', 'https://services.powerequipment.honda.com/content/images/ee/models/curves/gx200.gif', { tol: { rel: 0.05 }, critical: true, note: '全油門曲線由原廠圖讀出；2000 rpm 以下與 3600 rpm 以上為外插' }),
      dragScale: d('閉油門阻力倍率', 1, '', { tol: { rel: 0.3 }, note: '用 EPA 通用曲線按排氣量縮放，不是這顆引擎的量測' }),
      tank: b('油箱容量', 3.1, 'L', GX), mass: b('乾重', 16.1, 'kg', GX), ppr: d('每轉脈衝數', 1, '', { note: '單缸每轉點火一次的常見做法' }), ...engineCommon(15, 600, 60),
    },
    price: null,
    build: () => ({
      shapes: [
        box([0.19, 0.2, 0.17], 'steel', [-0.011, 0, -0.105]), cyl(0.1, 0.075, 'red', [0, 0, -0.2275]), box([0.13, 0.11, 0.13], 'alu', [0.095, 0.133, -0.1], { weight: 0.5 }), box([0.1, 0.085, 0.14], 'black', [0.1, -0.1455, -0.11], { weight: 0.3 }), box([0.08, 0.2, 0.2], 'white', [0.2, 0, -0.14], { weight: 0.1 }),
        cyl(0.01, 0.056, 'silver', [0, 0, 0.008], { moving: true }),
      ],
      frames: { crank: { label: '曲軸輸出', ...at(0, 0, 0.036), moving: true, shaft: true }, base: { label: '底座', ...at(-0.106, 0, -0.105, FACE.back) }, bell: { label: '輸出端面', ...at(0, 0, -0.02) }, tank: { label: '油箱中心', ...at(0.2, 0, -0.14) } },
      mate: at(-0.106, 0, -0.105, FACE.front), joint: hinge(),
      pins: enginePins([0.1, -0.188, -0.16]),
    }),
  },
  toyota25: {
    name: '2.5 L 四缸汽車引擎', group: '引擎與傳動', model: 'Toyota A25A-FKS（TNGA 2.5 L）', device: 'engine', desc: '最大 249 N·m @ 4800 rpm、151 kW @ 6600 rpm。全油門扭力與油耗用美國 EPA 公開的資料。',
    limits: IFACE + '重量、外形尺寸是假設值；不算冷車、爆震與排放。要另外裝油箱。',
    design: {},
    spec: {
      inertia: c('曲軸與飛輪慣量', 0.095, 'kg·m²', EPA + '（EPA 依類似引擎估計）', { tol: { rel: 0.3 }, critical: true }), idle: c('怠速', 700 * RPM, 'rad/s', EPA + '（EPA 估計）'), stall: d('低於此轉速熄火', 350 * RPM, 'rad/s'),
      torqueScale: c('扭力倍率', 1, '', EPA + '（EPA 由 Toyota 2016 年 Aachen 論文的圖數位化）', { tol: { rel: 0.05 }, critical: true }), dragScale: c('閉油門阻力倍率', 1, '', EPA + '（EPA 預設曲線按排氣量縮放，不是實測）', { tol: { rel: 0.2 } }),
      mass: d('重量', 120, 'kg', { tol: { rel: 0.2 }, note: '沒查到原廠重量' }), ppr: c('每轉脈衝數', 2, '', '四缸四行程每轉點火兩次'), ...engineCommon(60, 350, 180),
    },
    price: null,
    build: () => ({
      shapes: [
        box([0.28, 0.3, 0.48], 'alu', [0.07, 0, -0.24]), box([0.16, 0.34, 0.5], 'silver', [0.29, 0, -0.25], { weight: 0.7 }), box([0.05, 0.28, 0.44], 'black', [0.395, 0, -0.24], { weight: 0.2 }), box([0.12, 0.24, 0.4], 'steel', [-0.13, 0, -0.24], { weight: 0.4 }),
        box([0.2, 0.12, 0.4], 'black', [0.24, 0.23, -0.24], { weight: 0.15 }), box([0.2, 0.08, 0.36], 'steel', [0.22, -0.21, -0.24], { weight: 0.4 }), decor(cyl(0.08, 0.03, 'black', [0, 0, -0.495])),
        cyl(0.14, 0.02, 'steel', [0, 0, 0.012], { moving: true }),
      ],
      frames: { crank: { label: '飛輪', ...at(0, 0, 0.022), moving: true, shaft: true }, bell: { label: '變速箱接合面', ...at(0, 0, 0) }, base: { label: '油底殼底面', ...at(-0.19, 0, -0.24, FACE.back) }, left: { label: '左側引擎腳', ...at(0.05, 0.15, -0.24, FACE.left) }, right: { label: '右側引擎腳', ...at(0.05, -0.15, -0.24, FACE.right) } },
      mate: at(-0.19, 0, -0.24, FACE.front), joint: hinge(),
      pins: enginePins([0.35, -0.17, -0.3]),
    }),
  },
  tank: {
    name: '油箱', group: '引擎與傳動', material: 'abs', desc: '用「供油」連到引擎。重量會隨油量減少。', limits: '不算油液晃動。',
    design: { x: mm('長', 350, 20, 2000), y: mm('寬', 500, 20, 2000), z: mm('高', 200, 20, 1000), wall: mm('壁厚', 4, 0.5, 20), fuel: { label: '油量', unit: '%', value: 0.5, min: 0, max: 1 } }, spec: {},
    build: ({ d: p, look }) => {
      const t = Math.min(p.wall, p.x / 3, p.y / 3, p.z / 3), inner = (p.x - 2 * t) * (p.y - 2 * t) * (p.z - 2 * t);
      return { shapes: [{ ...box([p.x, p.y, p.z], look), weight: 1 - inner / (p.x * p.y * p.z) }], frames: { ...faces([p.x, p.y, p.z]), tank: { label: '油箱中心', ...at(0, 0, 0) } }, mate: at(0, 0, -p.z / 2) };
    },
  },
  mx5box: {
    name: '六速手排變速箱', group: '引擎與傳動', model: 'Mazda MX-5（ND）6MT 齒比', device: 'gearbox', desc: '含離合器，齒比 5.087／2.991／2.035／1.594／1.286／1.000。用「傳動」連接引擎、差速器和車輪。', limits: '選檔與離合器假設用伺服致動器操作；重量、尺寸、離合器容量、效率是假設值；不算同步器與齒輪背隙。',
    design: {},
    spec: {
      r1: b('一檔', 5.087, ':1', MX5), r2: b('二檔', 2.991, ':1', MX5), r3: b('三檔', 2.035, ':1', MX5), r4: b('四檔', 1.594, ':1', MX5), r5: b('五檔', 1.286, ':1', MX5), r6: b('六檔', 1, ':1', MX5),
      rev: b('倒檔', 4.696, ':1', MX5), auto: d('離心離合器起始轉速', 0, 'rad/s', { note: '0 代表用訊號控制' }), ...gearSpec(380, 40),
    },
    price: null,
    build: () => ({
      shapes: [cyl(0.19, 0.16, 'alu', [0, 0, 0.11], { weight: 0.4 }), box([0.2, 0.18, 0.4], 'alu', [0, 0, 0.39]), decor(cyl(0.04, 0.06, 'steel', [0, 0, 0.62]))],
      frames: { output: { label: '輸出端', ...at(0, 0, 0.59) }, bottom: { label: '底面', ...at(-0.1, 0, 0.39, FACE.back) }, top: { label: '上面', ...at(0.1, 0, 0.39, FACE.front) } },
      mate: at(0, 0, 0), pins: gearPins([0, -0.09, 0.25]),
    }),
  },
  gearbox: {
    name: '自訂變速箱', group: '引擎與傳動', device: 'gearbox', desc: '自己決定齒比、離合器和外形。離心離合器起始轉速大於 0 就會自動接合，不用訊號。齒比填 0 代表沒有那一檔。', limits: '預設數值全部是假設。',
    design: { x: mm('高', 120, 10, 1000), y: mm('寬', 120, 10, 1000), h: mm('長', 100, 10, 2000) },
    spec: { r1: d('一檔', 6, ':1'), r2: d('二檔', 0, ':1'), r3: d('三檔', 0, ':1'), r4: d('四檔', 0, ':1'), r5: d('五檔', 0, ':1'), r6: d('六檔', 0, ':1'), rev: d('倒檔', 0, ':1'), auto: d('離心離合器起始轉速', 1800 * RPM, 'rad/s'), ...gearSpec(25, 5) },
    price: null,
    build: ({ d: p }) => ({ shapes: [box([p.x, p.y, p.h], 'alu', [0, 0, p.h / 2])], frames: { output: { label: '輸出端', ...at(0, 0, p.h) }, bottom: { label: '底面', ...at(-p.x / 2, 0, p.h / 2, FACE.back) } }, mate: at(0, 0, 0), pins: gearPins([0, -p.y / 2, p.h * 0.2]) }),
  },
  diff: {
    name: '最終傳動與差速器', group: '引擎與傳動', desc: '開放式差速器：兩輪扭力相同，轉速可以不同。', limits: '重量、尺寸、效率是假設值；不含限滑。',
    design: { x: mm('長', 260, 20, 1000), y: mm('寬', 200, 20, 1000), z: mm('高', 220, 20, 1000) },
    spec: { ratio: b('最終減速比', 2.866, ':1', MX5), efficiency: d('傳動效率', 0.96, '', { tol: { range: [0.93, 0.98] } }), mass: d('重量', 25, 'kg', { tol: { rel: 0.2 } }) }, price: null,
    build: ({ d: p }) => ({ shapes: [box([p.x, p.y, p.z], 'alu')], frames: faces([p.x, p.y, p.z]), mate: at(0, 0, -p.z / 2) }),
  },
  hub: {
    name: '輪轂（含煞車）', group: '引擎與傳動', device: 'brake', desc: '輪子的轉軸。煞車用脈寬控制：1000 µs 放開、2000 µs 全煞。', limits: '預設數值全部是假設；不算煞車升溫與來令衰退。',
    design: { r: mm('座半徑', 60, 5, 500), h: mm('座長', 80, 5, 500), out: mm('軸伸出', 40, 1, 500) },
    spec: { mass: d('重量', 8, 'kg', { tol: { rel: 0.2 } }), friction: d('軸承摩擦扭力', 0.3, 'N·m', { tol: { rel: 0.5 } }), damping: d('阻尼', 0.002, 'N·m·s/rad'), brake: d('最大煞車扭力', 1200, 'N·m', { tol: { rel: 0.2 }, critical: true }), brakeTime: d('煞車致動器走完全程', 0.15, 's') }, price: null,
    build: ({ d: p, s }) => ({
      shapes: [cyl(p.r, p.h, 'steel', [0, 0, -p.h / 2]), cyl(p.r * 0.5, p.out, 'silver', [0, 0, p.out / 2], { moving: true })],
      frames: { shaft: { label: '輪軸', ...at(0, 0, p.out), moving: true, shaft: true }, bottom: { label: '座底', ...at(0, 0, -p.h, FACE.bottom) }, back: { label: '座側面', ...at(-p.r, 0, -p.h / 2, FACE.back) } },
      mate: at(0, 0, -p.h), joint: hinge({ friction: s.friction, damping: s.damping }),
      pins: row([...V12, { name: 'BRK', label: '煞車訊號', role: 'in' }], (i) => [-p.r, (i - 1) * 0.01, -p.h * 0.7], [-1, 0, 0]),
    }),
  },
};
