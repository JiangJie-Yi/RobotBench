/**
 * 料件工坊的匯入：零件 JSON、STL、規格表（CSV 或貼上的表格）、規格書文字。
 *
 * 不管資料從哪裡來，都先整理成「草稿」（PartDraft：名稱、device、外形尺寸、一筆筆數值與出處），
 * 再由 fromDraft() 套上各 device 的範本（外形、接點、腳位、關節）組成零件 JSON。
 * 沒有資料的必要數值一律留空（value = null，「待補」），validatePart 會擋住不讓存檔；
 * 模擬需要、但規格書幾乎不會寫的數值（熱阻、轉子慣量……）用程式預設的 D 級假設，並寫明是假設。
 */
import { ASSUME, type Grade } from './param.ts';
import { isClosed, parseStl, unitProps, type Meshes } from './shapes.ts';
import type { DeviceKind, Field, Group } from './types.ts';
import { MATERIALS } from './materials.ts';
import {
  convertUnit, decodeTris, DEVICE_SPEC, encodeTris, expectedUnit, GROUPS, meshKeyOf, PART_FORMAT, PART_VERSION, validatePart,
  type Checked, type FrameJson, type Num, type Origin, type ParamJson, type PartSpecJson, type PinJson, type V3,
} from './partSchema.ts';

export const todayIso = () => new Date().toISOString().slice(0, 10);
const r6 = (x: number) => +x.toPrecision(6);

// ─────────────────────────────── 零件 JSON

export const BUNDLE_FORMAT = 'robotbench-parts' as const;
export interface Bundle { format: typeof BUNDLE_FORMAT; version: 1; parts: PartSpecJson[] }
/** 讀零件 JSON（單一零件或一包多個）。每個零件各自檢查 */
export function parsePartFile(text: string): { results: Checked[]; error: string | null } {
  if (text.length > 60_000_000) return { results: [], error: '檔案太大（最多約 60 MB）' };
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { return { results: [], error: `不是 JSON：${(e as Error).message}` }; }
  const o = raw as { format?: unknown; parts?: unknown };
  if (o && typeof o === 'object' && o.format === BUNDLE_FORMAT) {
    if (!Array.isArray(o.parts) || !o.parts.length) return { results: [], error: '零件包裡沒有零件' };
    if (o.parts.length > 500) return { results: [], error: '零件包太大（最多 500 個）' };
    return { results: o.parts.map((p) => validatePart(p)), error: null };
  }
  if (o && typeof o === 'object' && (o as { format?: unknown }).format === 'robotbench') return { results: [], error: '這是機器人檔案，不是零件檔；請用「檔案 → 開啟」' };
  return { results: [validatePart(raw)], error: null };
}
/** 分享用的檔案內容 */
export const partFileText = (parts: PartSpecJson[]) => JSON.stringify(parts.length === 1 ? parts[0] : ({ format: BUNDLE_FORMAT, version: 1, parts } satisfies Bundle), null, 1);
export const partFileName = (parts: PartSpecJson[]) => `${(parts.length === 1 ? parts[0].name : `零件包-${parts.length}個`).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60)}.rbpart.json`;
/** 新的型號鍵：u_ 加上名稱的英數字與一段亂碼 */
export function newPartId(name: string, taken: ReadonlySet<string> = new Set()) {
  const stem = name.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase().slice(0, 24) || 'part';
  for (;;) { const id = `u_${stem}_${Math.random().toString(36).slice(2, 7)}`; if (!taken.has(id)) return id; }
}

// ─────────────────────────────── 範本

/** 外形尺寸（m）。box：x 長（前後）、y 寬、z 高；cyl：d 直徑、h 長（軸向 z） */
export interface Body { shape: 'box' | 'cyl'; x?: number; y?: number; z?: number; d?: number; h?: number }
/** 草稿裡的一筆數值；key 用 KEYS 裡的名稱，value 已換成 unit */
export interface DraftValue { key: string; value: number | null; unit: string; /** 原文，讓人對照 */ quote?: string; note?: string; /** 這筆自己的來源；沒有就用草稿的 */ source?: string; grade?: Grade }
export interface PartDraft {
  name: string; model?: string; desc?: string; group?: Group; device?: DeviceKind | null;
  body?: Body | null; material?: string | null;
  values: DraftValue[];
  /** 編碼器（直流馬達） */
  encoder?: boolean;
}
/** 草稿可以用的數值種類：key → [中文名稱, 標準單位] */
export const KEYS: Record<string, [string, string]> = {
  volts: ['額定電壓', 'V'], minV: ['最低工作電壓', 'V'], maxV: ['最高工作電壓', 'V'],
  noLoadSpeed: ['空載轉速', 'rad/s'], noLoadCurrent: ['空載電流', 'A'], stallCurrent: ['堵轉電流', 'A'], stallTorque: ['堵轉扭力', 'N·m'], ratedTorque: ['額定扭力', 'N·m'], peakTorque: ['瞬間扭力上限', 'N·m'],
  ratio: ['減速比', ':1'], cpr: ['編碼器每輸出軸轉計數', 'count/rev'], power: ['額定功率', 'W'], idle: ['待機電流', 'A'],
  mass: ['重量', 'kg'], length: ['長', 'm'], width: ['寬', 'm'], height: ['高', 'm'], diameter: ['直徑', 'm'],
  voltage: ['標稱電壓', 'V'], full: ['充飽電壓', 'V'], capacity: ['容量', 'Ah'], resistance: ['內阻', 'Ω'], maxCurrent: ['最大電流', 'A'], cRate: ['放電倍率', 'C'],
  out: ['輸出電壓', 'V'], minIn: ['最低輸入電壓', 'V'], maxIn: ['最高輸入電壓', 'V'], efficiency: ['效率', ''],
  continuous: ['連續電流', 'A'], peak: ['峰值電流', 'A'], logicMin: ['邏輯電壓下限', 'V'], logicMax: ['邏輯電壓上限', 'V'],
  range: ['最遠距離', 'm'], min: ['最近距離', 'm'], angle: ['量測角', 'rad'], noise: ['測距雜訊', 'm'],
  gyroNoise: ['陀螺儀雜訊密度', 'dps/√Hz'], accelNoise: ['加速度計雜訊密度', 'g/√Hz'], gyroBias: ['陀螺儀零點偏移', 'dps'], accelBias: ['加速度計零點偏移', 'g'],
  force: ['動作力', 'N'], brake: ['最大煞車扭力', 'N·m'],
};
/** 範本支援的 device（沒有 device 就是結構件） */
export const TEMPLATE_DEVICES: readonly (DeviceKind | null)[] = [null, 'dcmotor', 'pwmServo', 'busServo', 'battery', 'regulator', 'driver', 'imu', 'sonar', 'switch'];
export const DEVICE_WORDS: Record<string, string> = { '': '結構件／沒有電的零件', dcmotor: '直流減速馬達', pwmServo: 'PWM 伺服', busServo: '匯流排伺服', battery: '電池', regulator: '降壓模組', driver: '馬達驅動板', imu: '慣性感測器', sonar: '超音波測距', switch: '接觸開關', shifter: '電平轉換板', busAdapter: '匯流排轉接板', gearbox: '變速箱', brake: '輪轂煞車', stepper: '步進馬達', stepDriver: '步進驅動器', bldc: '無刷馬達', esc: '無刷電調' };
const GROUP_OF: Record<string, Group> = { dcmotor: '馬達', pwmServo: '馬達', busServo: '馬達', battery: '電源', regulator: '電源', driver: '控制與感測', imu: '控制與感測', sonar: '控制與感測', switch: '控制與感測' };
/** 每種 device 一定要從規格書來的數值（草稿 key）；缺了就待補 */
export const ESSENTIAL: Record<string, string[]> = {
  '': [], dcmotor: ['volts', 'noLoadSpeed', 'noLoadCurrent', 'stallCurrent', 'stallTorque', 'ratio', 'mass'],
  pwmServo: ['volts', 'minV', 'maxV', 'noLoadSpeed', 'noLoadCurrent', 'stallCurrent', 'stallTorque', 'mass'], busServo: ['volts', 'minV', 'maxV', 'noLoadSpeed', 'noLoadCurrent', 'stallCurrent', 'stallTorque', 'mass'],
  battery: ['voltage', 'full', 'capacity', 'resistance', 'maxCurrent', 'mass'], regulator: ['out', 'maxCurrent', 'minIn', 'maxIn', 'mass'],
  driver: ['minV', 'maxV', 'logicMin', 'logicMax', 'continuous', 'peak', 'resistance', 'mass'], imu: ['minV', 'maxV', 'gyroNoise', 'accelNoise', 'gyroBias', 'accelBias', 'mass'],
  sonar: ['minV', 'maxV', 'range', 'min', 'angle', 'mass'], switch: ['force'],
};
const SIMILAR = '程式預設的假設值（同類零件常見量級），不是這顆零件的資料';
const dParam = (label: string, value: number, unit: string, date: string, note = SIMILAR, x: Partial<ParamJson> = {}): ParamJson => ({ label, value, unit, grade: 'D', source: ASSUME, date, note, ...x });
const mmField = (label: string, m: number, lo: number, hi: number): Field => ({ label, unit: 'mm', value: m, min: lo, max: hi });
const deg = Math.PI / 180;

function faceFrames(x: Num, y: Num, z: Num, cz: Num): Record<string, FrameJson> {
  const half = (v: Num) => (typeof v === 'number' ? v / 2 : `${v} / 2`);
  const neg = (v: Num) => (typeof v === 'number' ? -v / 2 : `-${v} / 2`);
  const zAt = (k: 1 | -1) => (typeof cz === 'number' && typeof z === 'number' ? cz + (k * z) / 2 : `${cz} ${k > 0 ? '+' : '-'} ${z} / 2`);
  return {
    top: { label: '上面', pos: [0, 0, zAt(1)] }, bottom: { label: '下面', pos: [0, 0, zAt(-1)], rot: 'bottom' },
    front: { label: '前面', pos: [half(x), 0, cz], rot: 'front' }, back: { label: '後面', pos: [neg(x), 0, cz], rot: 'back' },
    left: { label: '左面', pos: [0, half(y), cz], rot: 'left' }, right: { label: '右面', pos: [0, neg(y), cz], rot: 'right' },
  };
}
const pinRow = (names: [string, Partial<PinJson>][], x: number, y0: number, z: number, step: number, dir: V3): PinJson[] =>
  names.map(([name, o], i) => ({ name, pos: [x, y0 + i * step, z], dir, ...o }) as PinJson);

/**
 * 草稿 → 零件 JSON。grade、source 是沒有個別出處時套用的（AI 草稿一律 D 級與固定來源）。
 * 回傳的 notes 列出推算與假設的數值，給介面顯示。
 */
export function fromDraft(draft: PartDraft, o: { id: string; grade: Grade; source: string; date?: string; origin: Origin }): { json: PartSpecJson; notes: string[] } {
  const date = o.date ?? todayIso(), dev = draft.device ?? null, key = dev ?? '', notes: string[] = [];
  const val = new Map(draft.values.filter((v) => Object.hasOwn(KEYS, v.key)).map((v) => [v.key, v]));
  const num = (k: string) => { const v = val.get(k); return v && v.value !== null && Number.isFinite(v.value) ? v.value : null; };
  const spec: Record<string, ParamJson> = {};
  /** 由草稿值寫一筆規格；沒值就待補 */
  const take = (k: string, specKey = k, label = KEYS[k]?.[0] ?? k, unit = expectedUnit(dev ?? undefined, specKey) ?? KEYS[k]?.[1] ?? '') => {
    const v = val.get(k), x = num(k);
    if (x === null) { spec[specKey] = { label, value: null, unit, grade: 'D', source: '待補：請填規格書上的數值', date, note: '規格書或使用者沒有提供' }; return null; }
    const c = convertUnit(x, v!.unit, unit);
    const g = v!.grade ?? o.grade, src = v!.source ?? o.source;
    spec[specKey] = { label, value: c ?? x, unit, grade: g, source: src, date, ...(v!.quote || v!.note ? { note: [v!.quote ? `原文：「${v!.quote.slice(0, 160)}」` : '', v!.note ?? ''].filter(Boolean).join('；') } : {}) };
    if (c === null) notes.push(`${label} 的單位「${v!.unit}」換不成 ${unit}，請檢查`);
    return c ?? x;
  };
  /** 由別的數值推算（C 級）；缺資料就待補 */
  const derive = (specKey: string, label: string, unit: string, value: number | null, how: string, extra: Partial<ParamJson> = {}) => {
    if (value === null || !Number.isFinite(value)) { spec[specKey] = { label, value: null, unit, grade: 'D', source: `待補：${how}，但缺少資料`, date }; return; }
    spec[specKey] = { label, value: r6(value), unit, grade: o.grade === 'D' ? 'D' : 'C', source: o.grade === 'D' ? o.source : `推算：${how}（根據：${o.source}）`, date, ...(o.grade === 'D' ? { note: `由 AI 草稿的數值推算：${how}` } : {}), ...extra };
  };
  const body = draft.body ?? null, fixedSize = !!(draft.model || dev);
  // ── 外形
  const L = body?.shape === 'box' ? body.x ?? num('length') : body?.h ?? num('length');
  const W = body?.shape === 'box' ? body.y ?? num('width') : body?.d ?? num('diameter');
  const H = body?.shape === 'box' ? body.z ?? num('height') : null;
  const sizeKnown = body?.shape === 'cyl' ? !!(L && W) : !!(L && W && H);
  if (!sizeKnown) notes.push('外形尺寸不完整，先用示意尺寸；請填規格書上的長寬高');
  const id = o.id;
  const json: PartSpecJson = {
    format: PART_FORMAT, version: PART_VERSION, id, name: draft.name.trim().slice(0, 80) || '未命名零件', group: draft.group && GROUPS.includes(draft.group) ? draft.group : GROUP_OF[key] ?? '結構',
    ...(draft.model ? { model: draft.model.slice(0, 120) } : {}), desc: (draft.desc ?? '').slice(0, 1000),
    ...(dev ? { device: dev } : {}), spec, shapes: [], frames: {}, mate: { pos: [0, 0, 0] }, origin: o.origin,
  };
  const limits: string[] = [];
  if (!sizeKnown) limits.push('外形是示意尺寸');
  const massKnown = num('mass') !== null;
  if (!dev && !massKnown && draft.material && Object.hasOwn(MATERIALS, draft.material)) json.material = draft.material;
  else take('mass');

  switch (dev) {
    case null: {
      const shape = body?.shape ?? 'box';
      if (shape === 'cyl') {
        json.design = fixedSize ? {} : { r: mmField('半徑', (W ?? 0.02) / 2, 0.0005, 2), h: mmField('長', L ?? 0.05, 0.0005, 5), fill: { label: '填充率', unit: '%', value: 1, min: 0.05, max: 1 } };
        const r: Num = fixedSize ? (W ?? 0.02) / 2 : 'd.r', h: Num = fixedSize ? L ?? 0.05 : 'd.h', half: Num = fixedSize ? (L ?? 0.05) / 2 : 'd.h / 2';
        json.shapes = [{ kind: 'cyl', r, h, pos: [0, 0, half] }];
        json.frames = { top: { label: '上端', pos: [0, 0, h] }, bottom: { label: '下端', pos: [0, 0, 0], rot: 'bottom' }, side: { label: '側面', pos: [r, 0, half], rot: 'front' } };
      } else {
        json.design = fixedSize ? {} : { x: mmField('長（前後）', L ?? 0.1, 0.0005, 5), y: mmField('寬（左右）', W ?? 0.06, 0.0005, 5), z: mmField('高', H ?? 0.01, 0.0002, 3), fill: { label: '填充率', unit: '%', value: 1, min: 0.05, max: 1 } };
        const [x, y, z]: V3 = fixedSize ? [L ?? 0.1, W ?? 0.06, H ?? 0.01] : ['d.x', 'd.y', 'd.z'];
        json.shapes = [{ kind: 'box', size: [x, y, z], pos: [0, 0, typeof z === 'number' ? z / 2 : 'd.z / 2'] }];
        json.frames = faceFrames(x, y, z, typeof z === 'number' ? z / 2 : 'd.z / 2');
      }
      break;
    }
    case 'dcmotor': {
      const v = take('volts'), w0 = take('noLoadSpeed'), i0 = take('noLoadCurrent'), is = take('stallCurrent'), ts = take('stallTorque'), ratio = take('ratio');
      derive('torquePerAmp', '每安培輸出扭力', 'N·m/A', ts !== null && is !== null && i0 !== null && is > i0 ? ts / (is - i0) : null, '堵轉扭力 ÷（堵轉電流 − 空載電流）', { critical: true, tol: { rel: 0.1 } });
      derive('friction', '齒輪箱與電刷摩擦', 'N·m', ts !== null && is !== null && i0 !== null && is > i0 ? (ts / (is - i0)) * i0 : null, '空載電流 × 每安培扭力', { tol: { rel: 0.5 } });
      if (num('ratedTorque') !== null) take('ratedTorque', 'continuous', '連續扭力上限'); else derive('continuous', '連續扭力上限', 'N·m', null, '規格書的額定扭力');
      if (num('peakTorque') !== null) take('peakTorque', 'peak', '瞬間扭力上限');
      const D = W ?? 0.025, len = L ?? 0.065, r = D / 2;
      spec.rotorInertia = dParam('轉子慣量（馬達軸）', r6(8e-7 * (D / 0.025) ** 4), 'kg·m²', date, '程式預設的假設值：依 25 mm 馬達的 8e-7 kg·m² 按直徑四次方縮放，不是這顆馬達的資料', { tol: { range: [r6(4e-7 * (D / 0.025) ** 4), r6(1.6e-6 * (D / 0.025) ** 4)] }, critical: true });
      thermalWinding(spec, date, D);
      const shaftR = Math.max(0.0015, r * 0.16), shaftL = Math.max(0.008, len * 0.2);
      json.shapes = [
        { kind: 'cyl', r, h: len, pos: [0, 0, -len / 2], look: 'silver', visible: false },
        { kind: 'cyl', r, h: len * 0.35, pos: [0, 0, -len * 0.175], look: 'silver', solid: false, weight: 0 },
        { kind: 'cyl', r: r * 0.96, h: len * 0.65, pos: [0, 0, -len * 0.675], look: 'steel', solid: false, weight: 0 },
        { kind: 'cyl', r: shaftR, h: shaftL, pos: [0, 0, shaftL / 2], look: 'silver', moving: true, weight: 0 },
      ];
      json.frames = { shaft: { label: '輸出軸', pos: [0, 0, shaftL], moving: true, shaft: true }, face: { label: '端面', pos: [0, 0, 0] }, back: { label: '尾端', pos: [0, 0, -len], rot: 'bottom' }, side: { label: '側面', pos: [-r, 0, -len / 2], rot: 'back' } };
      json.mate = { pos: [0, 0, 0], rot: 'bottom' };
      json.joint = { type: 'hinge', friction: 's.friction', armature: ratio !== null ? 's.rotorInertia * s.ratio ^ 2' : 's.rotorInertia' };
      const pins: [string, Partial<PinJson>][] = [['M1', { role: 'motor', label: '馬達 +' }], ['M2', { role: 'motor', label: '馬達 −' }]];
      if (draft.encoder) {
        take('minV', 'encMin', '編碼器最低電壓'); take('maxV', 'encMax', '編碼器最高電壓');
        if (num('cpr') !== null) take('cpr'); else derive('cpr', '編碼器每輸出軸轉計數', 'count/rev', null, '規格書的 CPR × 減速比');
        pins.push(['VCC', { role: 'supply', min: 's.encMin', max: 's.encMax', label: '編碼器 VCC' }], ['GND', { role: 'gnd', label: '編碼器 GND' }], ['A', { role: 'out', ref: 'VCC', label: '編碼器 A' }], ['B', { role: 'out', ref: 'VCC', label: '編碼器 B' }]);
      }
      json.pins = pinRow(pins, r, -0.00254 * (pins.length - 1) / 2, -len + 0.006, 0.00254, [1, 0, 0]);
      limits.push('軸與接線端的位置是示意', '不算背隙與電感', '熱阻與轉子慣量是程式預設的假設');
      if (v === null || w0 === null) notes.push('沒有額定電壓或空載轉速，馬達方程式算不出來');
      break;
    }
    case 'pwmServo': case 'busServo': {
      take('volts'); take('minV'); take('maxV'); take('noLoadSpeed'); const i0 = take('noLoadCurrent'), is = take('stallCurrent'), ts = take('stallTorque');
      derive('torquePerAmp', '每安培輸出扭力', 'N·m/A', ts !== null && is !== null && i0 !== null && is > i0 ? ts / (is - i0) : null, '堵轉扭力 ÷（堵轉電流 − 空載電流）', { critical: true, tol: { rel: 0.15 } });
      derive('friction', '摩擦扭力', 'N·m', ts !== null && is !== null && i0 !== null && is > i0 ? (ts / (is - i0)) * i0 : null, '空載電流 × 每安培扭力', { tol: { rel: 0.5 } });
      if (num('ratedTorque') !== null) take('ratedTorque', 'continuous', '額定扭力');
      if (num('idle') !== null) take('idle');
      spec.armature = dParam('換算到輸出軸的轉子慣量', r6(0.007 * (ts ?? 1)), 'kg·m²', date, '程式預設的假設值：依 FS5115M、STS3215 的量級（約 0.007 × 堵轉扭力），不是這顆伺服的資料', { tol: { rel: 0.5 } });
      spec.full = dParam('出全力所需的角度誤差', 0.12, 'rad', date, '程式預設的假設值：位置迴路的增益原廠幾乎不公開', { tol: { range: [0.06, 0.25] }, critical: true });
      if (dev === 'pwmServo') spec.usPerRad = dParam('每弧度脈寬', r6(2000 / Math.PI), 'µs/rad', date, '程式預設的假設值：500–2500 µs 約 180°，請對照規格書');
      thermalWinding(spec, date, Math.max(W ?? 0.02, 0.02));
      const x = L ?? 0.04, y = W ?? 0.02, z = H ?? 0.038, off = x / 4;
      json.design = { ...(dev === 'busServo' ? { id: { label: '匯流排 ID', unit: '', value: 1, min: 1, max: 253, int: true } } : {}), lo: { label: '最小角度', unit: '°', value: -90 * deg, min: -180 * deg, max: 0 }, hi: { label: '最大角度', unit: '°', value: 90 * deg, min: 0, max: 180 * deg } };
      json.shapes = [{ kind: 'box', size: [x, y, z], pos: [-off, 0, -z / 2], look: 'black' }, { kind: 'cyl', r: Math.max(0.0025, y * 0.15), h: 0.0025, pos: [0, 0, 0.00125], look: 'brass', moving: true }, { kind: 'cyl', r: Math.max(0.006, y * 0.4), h: 0.002, pos: [0, 0, 0.0035], look: 'white', moving: true, weight: 0.5 }];
      json.frames = { horn: { label: '輸出盤', pos: [0, 0, 0.0045], moving: true }, top: { label: '殼上面', pos: [-off - x / 4, 0, 0] }, bottom: { label: '殼底', pos: [-off, 0, -z], rot: 'bottom' }, left: { label: '殼左側', pos: [-off, y / 2, -z / 2], rot: 'left' }, right: { label: '殼右側', pos: [-off, -y / 2, -z / 2], rot: 'right' }, back: { label: '殼尾端', pos: [-off - x / 2, 0, -z / 2], rot: 'back' } };
      json.mate = { pos: [-off, 0, -z] };
      json.joint = { type: 'hinge', range: ['d.lo', 'd.hi'], friction: 's.friction', armature: 's.armature' };
      json.pins = pinRow([['GND', { role: 'gnd', color: '#1c1f1e' }], ['V+', { role: 'supply', min: 's.minV', max: 's.maxV', color: '#c8322b' }], dev === 'busServo' ? ['DATA', { role: 'bus', label: '匯流排 DATA', color: '#3a6fc8' }] : ['SIG', { role: 'in', label: '控制訊號', color: '#e0a52b' }]], -off - x / 2, -0.00254, -z * 0.8, 0.00254, [-1, 0, 0]);
      limits.push('輸出軸位置與鎖附耳片是示意', '位置迴路增益、轉子慣量、熱阻是程式預設的假設');
      break;
    }
    case 'battery': {
      take('voltage', 'voltage', '開路電壓'); take('full'); take('capacity'); take('resistance', 'resistance', '電池與線路內阻');
      const cap = num('capacity'), c = num('cRate');
      if (num('maxCurrent') !== null) take('maxCurrent', 'maxCurrent', '最大放電電流'); else derive('maxCurrent', '最大放電電流', 'A', cap !== null && c !== null ? cap * c : null, '放電倍率 C × 容量');
      spec.usable = dParam('可用電量比例', 0.8, '', date, SIMILAR, { tol: { range: [0.7, 0.9] } });
      const m = num('mass') ?? 0.2;
      spec.cth = dParam('熱容量', r6(m * 1000), 'J/K', date, '程式預設的假設值：重量 × 比熱 1000 J/(kg·K)');
      spec.rth = dParam('熱阻：電池到空氣', 6, 'K/W', date, SIMILAR, { tol: { rel: 0.4 }, critical: true });
      spec.tmax = dParam('溫度上限', 60, '°C', date, '程式預設的假設值：鋰電池常見放電上限，請對照規格書');
      const [x, y, z] = [L ?? 0.1, W ?? 0.035, H ?? 0.025];
      json.shapes = [{ kind: 'box', size: [x, y, z], pos: [0, 0, z / 2], look: 'orange' }];
      json.frames = faceFrames(x, y, z, z / 2);
      json.pins = [{ name: '+', role: 'source', volts: 's.full', typical: 's.voltage', needs: false, color: '#c8322b', pos: [x / 2, Math.min(0.005, y / 4), z / 2], dir: [1, 0, 0] }, { name: '-', label: '−', role: 'gnd', color: '#1c1f1e', pos: [x / 2, -Math.min(0.005, y / 4), z / 2], dir: [1, 0, 0] }];
      limits.push('電壓不會隨電量下降', '出線位置是示意', '熱阻、可用電量比例是程式預設的假設');
      break;
    }
    case 'regulator': {
      take('out', 'out', '輸出電壓'); take('maxCurrent', 'maxCurrent', '輸出電流上限'); take('minIn'); take('maxIn');
      if (num('efficiency') !== null) take('efficiency', 'efficiency', '轉換效率'); else spec.efficiency = dParam('轉換效率', 0.85, '', date, SIMILAR, { tol: { range: [0.75, 0.93] } });
      const [x, y, z] = [L ?? 0.03, W ?? 0.02, H ?? 0.006];
      json.shapes = [{ kind: 'box', size: [x, y, z], pos: [0, 0, z / 2], look: 'pcb' }];
      json.frames = faceFrames(x, y, z, z / 2);
      json.pins = pinRow([['VIN', { role: 'supply', min: 's.minIn', max: 's.maxIn' }], ['GND', { role: 'gnd' }], ['VOUT', { role: 'source', volts: 's.out', typical: 's.out', needs: true }]], -x * 0.4, -0.00254, z, 0.00254, [0, 0, 1]);
      limits.push('腳位位置是示意');
      break;
    }
    case 'driver': {
      take('minV'); take('maxV'); take('logicMin'); take('logicMax'); take('continuous', 'continuous', '連續電流'); take('peak', 'peak', '峰值電流');
      const ron = take('resistance', 'resistance', '導通電阻（兩臂合計）'), cont = num('continuous');
      derive('rth', '熱阻：晶片到空氣', 'K/W', ron && cont ? (150 - 25) / (cont ** 2 * ron) : null, '連續電流在 25 °C 環境剛好到 150 °C：(150 − 25) ÷ (連續電流² × 導通電阻)', { tol: { rel: 0.3 }, critical: true });
      spec.tau = dParam('升溫時間常數', 40, 's', date, SIMILAR, { tol: { rel: 0.5 } });
      spec.tshut = dParam('過熱保護溫度', 150, '°C', date, '程式預設的假設值：常見驅動晶片 150 °C 以上關閉，請對照規格書');
      spec.treset = dParam('過熱保護恢復溫度', 135, '°C', date, '程式預設的假設值，請對照規格書');
      const [x, y, z] = [L ?? 0.03, W ?? 0.04, H ?? 0.008];
      json.shapes = [{ kind: 'box', size: [x, y, z], pos: [0, 0, z / 2], look: 'pcb' }];
      json.frames = faceFrames(x, y, z, z / 2);
      json.pins = [
        ...pinRow([['INA', { role: 'in' }], ['INB', { role: 'in' }], ['PWM', { role: 'in' }], ['VDD', { role: 'supply', min: 's.logicMin', max: 's.logicMax' }], ['GND2', { role: 'gnd', label: 'GND' }]], -x * 0.4, -0.00508, z, 0.00254, [0, 0, 1]),
        ...pinRow([['OUTA', { role: 'bridge' }], ['OUTB', { role: 'bridge' }], ['GND', { role: 'gnd' }], ['VIN', { role: 'supply', min: 's.minV', max: 's.maxV' }]], x * 0.4, -0.0075, z, 0.005, [0, 0, 1]),
      ];
      limits.push('PWM 以平均電壓近似', '腳位位置是示意', '升溫時間常數與保護溫度是程式預設的假設');
      break;
    }
    case 'imu': {
      take('minV'); take('maxV'); take('gyroNoise'); take('accelNoise');
      const gb = num('gyroBias'), ab = num('accelBias');
      spec.gyroBias = gb === null ? { label: '陀螺儀零點偏移', value: null, unit: 'dps', grade: 'D', source: '待補：規格書的典型零點偏移', date } : { label: '陀螺儀零點偏移', value: 0, unit: 'dps', grade: val.get('gyroBias')!.grade ?? o.grade, source: val.get('gyroBias')!.source ?? o.source, date, tol: { sigma: Math.abs(gb) }, critical: true, note: `規格書典型 ±${gb} dps，當成 1 個標準差` };
      spec.accelBias = ab === null ? { label: '加速度計零點偏移', value: null, unit: 'g', grade: 'D', source: '待補：規格書的典型零點偏移', date } : { label: '加速度計零點偏移', value: 0, unit: 'g', grade: val.get('accelBias')!.grade ?? o.grade, source: val.get('accelBias')!.source ?? o.source, date, tol: { sigma: Math.abs(ab) }, critical: true, note: `規格書典型 ±${ab} g，當成 1 個標準差` };
      spec.mountAngle = dParam('安裝傾斜', 0, 'rad', date, '組裝誤差，假設標準差 0.5°', { tol: { sigma: 0.0087 }, critical: true });
      const [x, y, z] = [L ?? 0.02, W ?? 0.013, H ?? 0.003];
      json.shapes = [{ kind: 'box', size: [x, y, z], pos: [0, 0, z / 2], look: 'pcb' }];
      json.frames = faceFrames(x, y, z, z / 2);
      json.pins = pinRow([['VIN', { role: 'supply', min: 's.minV', max: 's.maxV' }], ['GND', { role: 'gnd' }], ['SDA', { role: 'io', ref: 'VIN' }], ['SCL', { role: 'io', ref: 'VIN' }]], -x * 0.4, -0.0038, z, 0.00254, [0, 0, 1]);
      limits.push('感測軸向假設和零件座標一致（x 前、y 左、z 上）', '模擬用 LSM6DSO 的暫存器介面', '腳位位置是示意');
      notes.push('慣性感測器的模擬沿用 LSM6DSO 的 I2C 暫存器，不同晶片的程式要自己對照');
      break;
    }
    case 'sonar': {
      take('minV'); take('maxV'); take('range', 'range', '最遠'); take('min', 'min', '最近'); take('angle', 'angle', '量測角');
      if (num('noise') !== null) take('noise', 'noise', '測距雜訊'); else derive('noise', '測距雜訊', 'm', null, '規格書的精度');
      const [x, y, z] = [L ?? 0.02, W ?? 0.045, H ?? 0.015];
      json.shapes = [{ kind: 'box', size: [x, y, z], pos: [0, 0, z / 2], look: 'pcb' }];
      json.frames = faceFrames(x, y, z, z / 2);
      json.pins = pinRow([['VCC', { role: 'supply', min: 's.minV', max: 's.maxV' }], ['TRIG', { role: 'in' }], ['ECHO', { role: 'out', ref: 'VCC' }], ['GND', { role: 'gnd' }]], -x * 0.4, -0.0038, z, 0.00254, [0, 0, 1]);
      limits.push('量測方向是零件的 +z（上面）', '腳位位置是示意');
      break;
    }
    case 'switch': {
      take('force', 'force', '動作力');
      json.design = { x: mmField('長', L ?? 0.012, 0.002, 0.3), y: mmField('寬', W ?? 0.006, 0.002, 0.3), z: mmField('高', H ?? 0.006, 0.001, 0.1) };
      json.shapes = [{ kind: 'box', size: ['d.x', 'd.y', 'd.z'], pos: [0, 0, 'd.z / 2'], look: 'black' }];
      json.frames = faceFrames('d.x', 'd.y', 'd.z', 'd.z / 2');
      json.pins = [{ name: 'COM', role: 'gnd', pos: ['-d.x / 2', '0.25 * d.y', 'd.z / 2'], dir: [-1, 0, 0] }, { name: 'NO', label: '訊號 NO', role: 'out', volts: 0, pos: ['-d.x / 2', '-0.25 * d.y', 'd.z / 2'], dir: [-1, 0, 0] }];
      break;
    }
    default: throw new Error(`範本沒有「${dev}」；請從現有零件複製再修改`);
  }
  if (dev && dev !== 'dcmotor' && dev !== 'pwmServo' && dev !== 'busServo') json.mate = { pos: [0, 0, 0] };
  // 草稿裡其他有意義、而且單位對得上的數值也收進規格（例如功率），讓人看得到出處
  for (const [k, v] of val) {
    if (k in spec || v.value === null || ['length', 'width', 'height', 'diameter', 'cRate', 'ratedTorque', 'peakTorque', 'minV', 'maxV', 'logicMin', 'logicMax', 'gyroBias', 'accelBias', 'minIn', 'maxIn'].includes(k)) continue;
    const u = expectedUnit(dev ?? undefined, k);
    if (u === undefined || u === KEYS[k][1]) take(k);
  }
  if (limits.length) json.limits = limits.join('；') + '。';
  // 主要外形一律可以被碰到；裝飾件不算重量
  if (!json.shapes.some((s) => (s.solid ?? true) && (s.weight === undefined || s.weight !== 0))) json.shapes[0] = { ...json.shapes[0], solid: true, weight: 1 };
  return { json, notes };
}
/** 馬達、伺服繞組的熱模型：規格書幾乎不給，用程式預設的假設（依直徑分大小兩級） */
function thermalWinding(spec: Record<string, ParamJson>, date: string, d: number) {
  const big = d > 0.03, w = big ? { rwh: 3, rha: 9, tauW: 20, tauH: 700 } : { rwh: 5, rha: 16, tauW: 12, tauH: 420 };
  spec.rwh = dParam('熱阻：繞組到外殼', w.rwh, 'K/W', date, SIMILAR, { tol: { rel: 0.3 }, critical: true });
  spec.rha = dParam('熱阻：外殼到空氣', w.rha, 'K/W', date, `${SIMILAR}；靜止空氣、沒有散熱片`, { tol: { rel: 0.3 }, critical: true });
  spec.tauW = dParam('繞組升溫時間常數', w.tauW, 's', date, SIMILAR, { tol: { rel: 0.4 } });
  spec.tauH = dParam('外殼升溫時間常數', w.tauH, 's', date, SIMILAR, { tol: { rel: 0.4 } });
  spec.tmax = dParam('繞組溫度上限', 100, '°C', date, '程式預設的假設值：原廠沒有標示時，超過就當作會損壞');
}
/** 數值待補的清單（給介面提示） */
export const blanksOf = (j: PartSpecJson) => Object.entries(j.spec).filter(([, p]) => p.value === null).map(([k, p]) => ({ key: k, label: p.label, unit: p.unit }));
/** 規格表裡由程式預設假設的數值 */
export const assumedOf = (j: PartSpecJson) => Object.entries(j.spec).filter(([, p]) => p.grade === 'D' && p.value !== null && p.source === ASSUME).map(([k, p]) => ({ key: k, label: p.label }));

// ─────────────────────────────── STL

export interface StlResult { json: PartSpecJson | null; meshes: Meshes; problems: string[]; notes: string[] }
/**
 * STL → 零件。scale 是檔案單位換成公尺的倍率（mm 檔 0.001）。重量用材料密度 × 體積，或直接給 mass（kg）。
 * 模型原點保留；接點放在外框六個面的中心，預設接觸面是外框底面。
 */
export function partFromStl(buf: ArrayBuffer, o: { id: string; name: string; fileName?: string; scale: number; material?: string; mass?: { kg: number; grade: Grade; source: string } | null; group?: Group; date?: string }): StlResult {
  const problems: string[] = [], notes: string[] = [];
  let tris: Float32Array;
  try { tris = parseStl(buf); } catch (e) { return { json: null, meshes: {}, problems: [(e as Error).message], notes }; }
  if (!tris.length) return { json: null, meshes: {}, problems: ['模型裡沒有三角形'], notes };
  if (tris.length / 9 > 400_000) problems.push(`三角形太多（${tris.length / 9} 個，最多 40 萬）；請先在 CAD 裡簡化`);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < tris.length; i++) { lo[i % 3] = Math.min(lo[i % 3], tris[i]); hi[i % 3] = Math.max(hi[i % 3], tris[i]); }
  const size = lo.map((v, i) => (hi[i] - v) * o.scale), mid = lo.map((v, i) => ((hi[i] + v) / 2) * o.scale);
  if (size.some((v) => !(v > 0))) problems.push('模型是平的（某一個方向厚度為 0）');
  if (size.some((v) => v > 20)) notes.push(`外框 ${size.map((v) => r6(v)).join(' × ')} m 很大，確定單位選對了？`);
  if (size.every((v) => v < 0.001)) notes.push(`外框 ${size.map((v) => r6(v * 1000)).join(' × ')} mm 很小，確定單位選對了？`);
  const closed = isClosed(tris);
  if (!closed) notes.push('模型不是封閉曲面，體積（重量、慣量）不準；請在 CAD 裡修補，或直接填實際重量');
  const vol = unitProps({ kind: 'mesh', mesh: 'x', scale: o.scale }, { x: { name: '', tris } }).mass;
  if (!(vol > 0)) problems.push('算不出體積（三角形方向可能反了，或不是封閉的實體）');
  if (problems.length) return { json: null, meshes: {}, problems, notes };
  const date = o.date ?? todayIso(), mat = o.material && Object.hasOwn(MATERIALS, o.material) ? o.material : 'pla';
  const json: PartSpecJson = {
    format: PART_FORMAT, version: PART_VERSION, id: o.id, name: o.name.slice(0, 80) || '匯入的模型', group: o.group ?? '結構',
    desc: `由 STL 匯入${o.fileName ? `（${o.fileName.slice(0, 80)}）` : ''}，外框 ${size.map((v) => r6(v * 1000)).join(' × ')} mm。`,
    limits: '碰撞用凸包近似，凹洞會被填平。' + (closed ? '' : '模型不是封閉曲面，體積不準。'),
    spec: o.mass ? { mass: { label: '重量', value: o.mass.kg, unit: 'kg', grade: o.mass.grade, source: o.mass.source, date, tol: { rel: o.mass.grade === 'A' ? 0.01 : 0.05 } } } : {},
    ...(o.mass ? {} : { material: mat }),
    design: o.mass ? {} : { fill: { label: '填充率', unit: '%', value: 1, min: 0.05, max: 1 } },
    shapes: [{ kind: 'mesh', mesh: 'main', scale: o.scale }],
    frames: faceFrames(size[0], size[1], size[2], mid[2]) as Record<string, FrameJson>,
    mate: { pos: [mid[0], mid[1], mid[2] - size[2] / 2] },
    meshes: { main: { name: (o.fileName ?? o.name).slice(0, 120), tris: encodeTris(tris) } },
    origin: { kind: 'import', at: date, from: o.fileName ?? 'STL' },
  };
  // 外框面的接點要移到外框中心（xy）
  for (const f of Object.values(json.frames)) f.pos = [Number(f.pos[0]) + mid[0], Number(f.pos[1]) + mid[1], f.pos[2]];
  if (!closed) notes.push('體積用「每個三角形到原點的四面體」加總，開口的模型會算錯');
  if (o.mass) notes.push('重量用你填的數值，依外形分配重心與慣量（假設材質均勻）');
  return { json, meshes: { [meshKeyOf(o.id, 'main')]: { name: o.fileName ?? o.name, tris: decodeTris(encodeTris(tris)) } }, problems, notes };
}

// ─────────────────────────────── 規格表與規格書文字

/** 欄位名稱的寫法（中英文）→ 草稿 key。越前面越具體 */
const SYN: [string, RegExp][] = [
  ['noLoadSpeed', /空載轉速|無負載轉速|無載轉速|no[-\s]?load\s*speed|free[-\s]?run(?:ning)?\s*speed/i],
  ['noLoadCurrent', /空載電流|無負載電流|無載電流|no[-\s]?load\s*current|free[-\s]?run(?:ning)?\s*current/i],
  ['stallCurrent', /堵轉電流|失速電流|鎖定電流|stall(?:ing)?\s*current/i],
  ['stallTorque', /堵轉扭力|堵轉力矩|堵轉轉矩|失速扭力|stall(?:ing)?\s*torque/i],
  ['ratedTorque', /額定扭力|額定力矩|額定轉矩|連續扭力|rated\s*torque|continuous\s*torque|nominal\s*torque/i],
  ['full', /充飽電壓|充電電壓|滿電電壓|charge\s*voltage|full(?:y charged)?\s*voltage/i],
  ['out', /輸出電壓|output\s*voltage/i],
  ['minIn', /輸入電壓|input\s*voltage|\bvin\b/i],
  ['maxCurrent', /最大放電電流|最大輸出電流|輸出電流|max(?:imum)?\s*(?:continuous\s*)?(?:discharge|output)\s*current|output\s*current/i],
  ['peak', /峰值電流|瞬間電流|peak\s*current/i],
  ['continuous', /連續電流|額定電流|continuous\s*current|rated\s*current/i],
  ['idle', /待機電流|靜態電流|standby\s*current|quiescent\s*current|idle\s*current/i],
  ['ratio', /減速比|齒比|gear\s*ratio|reduction\s*ratio|\bratio\b/i],
  ['cpr', /\bCPR\b|counts?\s*per\s*rev|每轉計數/i],
  ['power', /額定功率|輸出功率|rated\s*power|output\s*power|功率|\bpower\b/i],
  ['capacity', /容量|capacity/i],
  ['cRate', /放電倍率|discharge\s*rate|\bC[-\s]?rate/i],
  ['resistance', /內阻|導通電阻|internal\s*resistance|on[-\s]?resistance|R\s*DS|resistance/i],
  ['efficiency', /效率|efficiency/i],
  ['range', /測距範圍|量測範圍|量測距離|measuring\s*range|ranging\s*distance|detection\s*range|\brange\b/i],
  ['angle', /量測角|測量角度|measuring\s*angle|beam\s*angle|effectual\s*angle/i],
  ['force', /動作力|操作力|operating\s*force|actuation\s*force/i],
  ['mass', /重量|質量|淨重|weight|\bmass\b/i],
  ['diameter', /直徑|外徑|diameter|\bOD\b/i],
  ['length', /總長|長度|\blength\b/i],
  ['stallTorque', /最大扭力|扭力|扭矩|轉矩|torque/i],
  ['noLoadSpeed', /轉速|\bspeed\b/i],
  ['volts', /額定電壓|工作電壓|標稱電壓|供電電壓|rated\s*voltage|nominal\s*voltage|operating\s*voltage|supply\s*voltage|voltage|電壓/i],
];
/** 數字（含千分位）＋可選範圍＋單位 */
const NUM = String.raw`[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?|[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?`;
const UNIT = String.raw`kgf?\s*[·.*\-]?\s*cm|oz\s*[·.*\-]?\s*in|mN\s*[·.*]?\s*m|N\s*[·.*]?\s*m(?!m)|N·m|Nm|r\/min|rpm|RPM|mAh|Ah|mA|A(?![a-zA-Z])|mV|V(?![a-zA-Z])|kW|W(?![a-zA-Z])|kg|g(?![a-zA-Z])|lb|mm|cm|m(?![a-zA-Z])|in(?![a-zA-Z])|°\/s|deg\/s|°C|℃|°|deg|mΩ|Ω|ohm|ms|s(?![a-zA-Z])|%|C(?![a-zA-Z])|N(?![a-zA-Z·])|gf`;
const PAIR = new RegExp(String.raw`(${NUM})(?:\s*(?:~|～|–|—|-|to|至)\s*(${NUM}))?\s*(${UNIT})`, 'g');
const normUnit = (u: string) => u.replace(/\s+/g, '').replace(/[.*\-]/g, '·').replace(/^kgf·?cm$/i, 'kg·cm').replace(/^kg·?cm$/i, 'kg·cm').replace(/^oz·?in$/i, 'oz·in').replace(/^N·?m$/i, 'N·m').replace(/^mN·?m$/i, 'mN·m').replace('RPM', 'rpm').replace('r/min', 'rpm').replace('deg/s', '°/s').replace('℃', '°C');
const toNum = (s: string) => +s.replace(/,/g, '');
/** 單位屬於哪一類 */
const KINDS = ['V', 'A', 'rad/s', 'N·m', 'kg', 'm', 'Ah', 'W', 'Ω', 's', 'rad', 'N'];
const kindOf = (u: string) => (u === 'C' ? 'C' : u === '%' ? '%' : u === '°C' ? '°C' : KINDS.find((k) => convertUnit(1, u, k) !== null) ?? null);

export interface Candidate { key: string; label: string; value: number; unit: string; quote: string; /** 範圍的另一端（例如 4.5–36 V 的 36） */ hi?: number; confidence: 'high' | 'low' }
function pairsIn(line: string): { v: number; hi?: number; u: string; at: number }[] {
  const out: { v: number; hi?: number; u: string; at: number }[] = [];
  let end = -1;
  for (const m of line.matchAll(PAIR)) {
    const u = normUnit(m[3]), at = m.index ?? 0, prev = out[out.length - 1];
    // 「4.5 V to 36 V」：兩個數字各帶單位，中間是範圍符號
    if (prev && prev.hi === undefined && !m[2] && prev.u === u && /^\s*(?:~|～|–|—|-|to|至)\s*$/.test(line.slice(end, at))) prev.hi = toNum(m[1]);
    else out.push({ v: toNum(m[1]), ...(m[2] ? { hi: toNum(m[2]) } : {}), u, at });
    end = at + m[0].length;
  }
  return out;
}
/** 「長 × 寬 × 高」 */
const DIMS = new RegExp(String.raw`(${NUM})\s*(?:mm)?\s*[x×*X]\s*(${NUM})\s*(?:mm)?(?:\s*[x×*X]\s*(${NUM}))?\s*(mm|cm|m|in)\b`);
/** 伺服常見的「0.2 s/60°」 */
const SEC60 = new RegExp(String.raw`(${NUM})\s*(?:s|sec|秒)\s*\/\s*60\s*(?:°|deg|度)`, 'i');

/**
 * 從規格書文字擷取常見欄位（電壓、電流、扭力、轉速、重量、尺寸……）。只用規則，不猜：
 * 依同一行的字眼（空載、堵轉、額定、峰值）和單位種類決定是哪個欄位；每筆都附原文，
 * 由使用者確認後才建立零件。同一欄位出現多次時全部列出，讓使用者挑。
 */
export function extractSpecs(text: string, device: DeviceKind | null = null): Candidate[] {
  const out: Candidate[] = [];
  const add = (key: string, value: number, quote: string, confidence: Candidate['confidence'], hi?: number) => {
    if (!Number.isFinite(value) || !Object.hasOwn(KEYS, key)) return;
    const q = quote.trim().replace(/\s+/g, ' ').slice(0, 160);
    if (out.some((c) => c.key === key && Math.abs(c.value - value) <= 1e-9 * Math.abs(value) && c.quote === q)) return;
    out.push({ key, label: KEYS[key][0], value: r6(value), unit: KEYS[key][1], quote: q, confidence, ...(hi !== undefined ? { hi: r6(hi) } : {}) });
  };
  const lines = text.replace(/\r/g, '').split(/\n|(?<=[；;。])/).map((l) => l.trim()).filter(Boolean).slice(0, 4000);
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li].slice(0, 400), pairs = pairsIn(line);
    const sec = SEC60.exec(line);
    if (sec) add('noLoadSpeed', (Math.PI / 3) / toNum(sec[1]), line, 'high');
    const dm = DIMS.exec(line);
    if (dm) {
      const k = convertUnit(1, dm[4], 'm')!, a = toNum(dm[1]) * k, b = toNum(dm[2]) * k, c = dm[3] ? toNum(dm[3]) * k : null;
      add('length', a, line, 'high'); add('width', b, line, 'high'); if (c !== null) add('height', c, line, 'high');
    }
    if (/減速比|齒比|gear\s*ratio|reduction|\bratio\b/i.test(line)) { const m = /(\d+(?:\.\d+)?)\s*[:：]\s*1\b/.exec(line) ?? /(?:ratio|減速比|齒比)[^\d]{0,8}(\d+(?:\.\d+)?)/i.exec(line); if (m) add('ratio', toNum(m[1]), line, 'high'); }
    if (/\bCPR\b|counts?\s*per\s*rev|每轉計數/i.test(line)) { const m = /(\d+(?:\.\d+)?)\s*(?:CPR|counts?)/i.exec(line) ?? /(?:CPR|每轉計數)[^\d]{0,8}(\d+(?:\.\d+)?)/i.exec(line); if (m) add('cpr', toNum(m[1]), line, 'low'); }
    if (!pairs.length) continue;
    // 標籤可能在同一行，也可能在上一行（表格被拆成兩行）
    let label = line.replace(new RegExp(PAIR.source, 'g'), ' ');
    if (!SYN.some(([, re]) => re.test(label)) && li > 0 && !pairsIn(lines[li - 1]).length) label = `${lines[li - 1]} ${label}`;
    const lk = SYN.find(([, re]) => re.test(label))?.[0] ?? null;
    const ctx = /空載|無負載|無載|no[-\s]?load|free[-\s]?run/i.test(label) ? 'noLoad' : /堵轉|失速|stall/i.test(label) ? 'stall' : /峰值|瞬間|peak|burst/i.test(label) ? 'peak' : /額定|連續|rated|continuous|nominal/i.test(label) ? 'rated' : null;
    const several = pairs.length > 1;
    for (const p of pairs) {
      if (sec && p.u === 's') continue;
      const kind = kindOf(p.u);
      if (!kind || kind === '°C' || kind === 's') continue;
      let key: string | null = null, conf: Candidate['confidence'] = several ? 'low' : 'high';
      switch (kind) {
        case 'rad/s': key = 'noLoadSpeed'; if (ctx === 'rated' || ctx === 'stall') conf = 'low'; break;
        case 'A':
          key = ctx === 'stall' ? 'stallCurrent' : ctx === 'noLoad' ? 'noLoadCurrent' : ctx === 'peak' ? 'peak' : lk && ['maxCurrent', 'peak', 'continuous', 'idle', 'noLoadCurrent', 'stallCurrent'].includes(lk) ? lk : ctx === 'rated' ? 'continuous' : null;
          if (key === 'continuous' && device !== 'driver' && device !== null) key = device === 'battery' || device === 'regulator' ? 'maxCurrent' : null;
          break;
        case 'N·m': key = ctx === 'rated' || lk === 'ratedTorque' ? 'ratedTorque' : ctx === 'peak' ? 'peakTorque' : /煞車|brake/i.test(label) ? 'brake' : 'stallTorque'; if (!ctx && lk !== 'stallTorque' && lk !== 'ratedTorque') conf = 'low'; break;
        case 'V':
          if (lk === 'out') key = 'out';
          else if (lk === 'full') key = 'full';
          else if (lk === 'minIn' || (device === 'regulator' && p.hi !== undefined)) { if (p.hi !== undefined) { add('minIn', p.v * (convertUnit(1, p.u, 'V') ?? 1), line, conf); add('maxIn', p.hi * (convertUnit(1, p.u, 'V') ?? 1), line, conf); continue; } key = 'minIn'; }
          else if (/邏輯|logic|VDD/i.test(label)) { if (p.hi !== undefined) { add('logicMin', p.v * (convertUnit(1, p.u, 'V') ?? 1), line, conf); add('logicMax', p.hi * (convertUnit(1, p.u, 'V') ?? 1), line, conf); continue; } key = 'logicMax'; }
          else if (p.hi !== undefined) { const k = convertUnit(1, p.u, 'V') ?? 1; add('minV', p.v * k, line, conf); add('maxV', p.hi * k, line, conf); if (device !== 'battery') add('volts', p.hi * k, line, 'low'); continue; }
          else key = device === 'battery' ? 'voltage' : 'volts';
          break;
        case 'kg': key = 'mass'; break;
        case 'm':
          if (lk === 'range' || /距離|distance/i.test(label)) { if (p.hi !== undefined) { const k = convertUnit(1, p.u, 'm') ?? 1; add('min', p.v * k, line, conf); add('range', p.hi * k, line, conf); continue; } key = /最近|min/i.test(label) ? 'min' : 'range'; }
          else if (lk === 'diameter') key = 'diameter';
          else if (lk === 'length') key = 'length';
          else if (/精度|解析度|accuracy|resolution/i.test(label)) key = 'noise';
          break;
        case 'Ah': key = 'capacity'; break;
        case 'W': key = 'power'; break;
        case 'Ω': key = 'resistance'; break;
        case 'C': key = lk === 'cRate' || device === 'battery' ? 'cRate' : null; break;
        case '%': key = lk === 'efficiency' ? 'efficiency' : null; break;
        case 'rad': key = lk === 'angle' ? 'angle' : null; break;
        case 'N': key = lk === 'force' || device === 'switch' ? 'force' : null; break;
      }
      if (!key) continue;
      if (!lk && !ctx) conf = 'low';
      const w = KEYS[key][1];
      const v = kind === 'C' ? p.v : kind === '%' ? p.v / 100 : convertUnit(p.v, p.u, w);
      if (v === null) continue;
      const hi = p.hi !== undefined ? (kind === '%' ? p.hi / 100 : convertUnit(p.hi, p.u, w) ?? undefined) : undefined;
      add(key, v, line, hi !== undefined ? 'low' : conf, hi);
    }
  }
  return out;
}

/** 貼上的表格（Excel、Google 試算表、CSV、Markdown 表格）→ 一列一列的格子 */
export function parseTable(text: string): string[][] {
  const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim() && !/^\s*\|?\s*:?-{2,}/.test(l)).slice(0, 2000);
  if (!lines.length) return [];
  const delim = lines.some((l) => l.includes('\t')) ? '\t' : lines.every((l) => l.includes('|')) ? '|' : lines.filter((l) => l.includes(';')).length > lines.filter((l) => l.includes(',')).length ? ';' : ',';
  const split = (l: string): string[] => {
    if (delim === '|') return l.replace(/^\s*\||\|\s*$/g, '').split('|').map((c) => c.trim());
    if (delim === '\t' || delim === ';') return l.split(delim).map((c) => c.trim());
    // CSV：引號裡的逗號不算
    const out: string[] = []; let cur = '', q = false;
    for (let i = 0; i < l.length; i++) { const ch = l[i]; if (ch === '"') { if (q && l[i + 1] === '"') { cur += '"'; i++; } else q = !q; } else if (ch === ',' && !q) { out.push(cur.trim()); cur = ''; } else cur += ch; }
    out.push(cur.trim());
    return out;
  };
  return lines.map(split);
}
/**
 * 規格表 → 候選數值。常見兩種排法：
 * 1. 每列一個欄位：「名稱, 數值, 單位, 來源」（單位、來源可以省略，數值可以帶單位）
 * 2. 第一列是欄位名稱、第二列起是數值（例如一列一個型號，只取第 row 列）
 */
export function tableCandidates(rows: string[][], device: DeviceKind | null = null, row = 1): Candidate[] {
  if (!rows.length) return [];
  const header = rows[0], wide = header.length > 2 && header.filter((c) => SYN.some(([, re]) => re.test(c))).length >= 2 && rows.length > 1;
  const pairs: [string, string, string][] = wide
    ? header.map((h, i) => [h, rows[Math.min(row, rows.length - 1)][i] ?? '', ''])
    : rows.map((r) => [r[0] ?? '', r[1] ?? '', r[2] ?? '']);
  const out: Candidate[] = [];
  for (const [name, value, unit] of pairs) {
    if (!name || !value) continue;
    // 單位可能寫在名稱的括號裡：「堵轉扭力 (kg·cm)」
    const u = unit || /[（(]\s*([^()（）]+?)\s*[)）]/.exec(name)?.[1] || '';
    const text = `${name.replace(/[（(][^()（）]*[)）]/g, '')}：${value}${/[a-zA-Z°%Ω]$/.test(value.trim()) ? '' : ` ${u}`}`;
    for (const c of extractSpecs(text, device)) out.push({ ...c, quote: [name, value, unit].filter(Boolean).join(' | ').slice(0, 160) });
  }
  return out;
}
/** 使用者勾選的候選數值 → 草稿數值；同一個 key 只留第一個 */
export function candidatesToValues(list: Candidate[], source?: string): DraftValue[] {
  const seen = new Set<string>(), out: DraftValue[] = [];
  for (const c of list) { if (seen.has(c.key)) continue; seen.add(c.key); out.push({ key: c.key, value: c.value, unit: c.unit, quote: c.quote, ...(source ? { source } : {}) }); }
  return out;
}
/** 尺寸候選值 → 外形 */
export function bodyFrom(values: DraftValue[], device: DeviceKind | null): Body | null {
  const g = (k: string) => values.find((v) => v.key === k && v.value !== null)?.value ?? undefined;
  const len = g('length'), w = g('width'), h = g('height'), d = g('diameter');
  if (device === 'dcmotor' || (d && !w)) return d || len ? { shape: 'cyl', d, h: len } : null;
  return len || w || h ? { shape: 'box', x: len, y: w, z: h } : null;
}
/** 依 device 需要的欄位，草稿還缺哪些 */
export const missingFor = (device: DeviceKind | null, values: DraftValue[]) => (ESSENTIAL[device ?? ''] ?? []).filter((k) => !values.some((v) => v.key === k && v.value !== null)).map((k) => ({ key: k, label: KEYS[k]?.[0] ?? k, unit: KEYS[k]?.[1] ?? '' }));
/** device 必要規格的名稱，給介面列表用 */
export const deviceSpecKeys = (device: string) => Object.keys(DEVICE_SPEC[device] ?? {});
