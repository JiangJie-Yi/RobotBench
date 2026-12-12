import { describe, expect, test } from 'vitest';
import { EXTRA } from '../src/core/parts/extra.ts';
import { DRIVES } from '../src/core/parts/drives.ts';
import { ELECTRONICS } from '../src/core/parts/electronics.ts';
import { STRUCTURE } from '../src/core/parts/structure.ts';
import { boundsOf, placeAll, resolveAll, TYPES } from '../src/core/doc.ts';
import { paramRows } from '../src/core/bom.ts';
import { compile } from '../src/core/compile.ts';
import { Maker } from '../src/core/maker.ts';
import { KGCM } from '../src/core/parts/drives.ts';

const ids = Object.keys(EXTRA);
const clash = ids.filter((id) => id in STRUCTURE || id in DRIVES || id in ELECTRONICS);
const one = (id: string) => { const m = new Maker('x'); m.add('a', id); const R = resolveAll(m.doc); return { doc: m.doc, R, r: R.get('a')! }; };
const ACTUATORS = new Set(['dcmotor', 'pwmServo', 'busServo']);

test('沒有和現有零件撞名、已併進索引，也只用允許的 device', () => {
  expect(clash).toEqual([]);
  for (const id of ids) expect(TYPES[id]).toBe(EXTRA[id]);
  for (const id of ids) expect([id, ['dcmotor', 'pwmServo', 'busServo', 'battery', 'driver'].includes(EXTRA[id].device!)]).toEqual([id, true]);
});

describe('數值來源', () => {
  test.each(ids)('%s 每個數值都有來源、日期、等級', (id) => {
    for (const r of paramRows(one(id).R)) expect([id, r.key, !!r.param.source, /^\d{4}-\d\d-\d\d$/.test(r.param.date), /^[ABCD]$/.test(r.param.grade)]).toEqual([id, r.key, true, true, true]);
    const t = EXTRA[id];
    if (t.price) expect([id, !!t.price.source && /^\d{4}-\d\d-\d\d$/.test(t.price.date), t.price.tiers.every(([n, p]) => n >= 1 && p > 0)]).toEqual([id, true, true]);
  });
  test.each(ids)('%s 有原廠規格頁或規格書連結，且型號不空', (id) => {
    const t = EXTRA[id], specs = Object.values(t.spec);
    expect(t.model).toBeTruthy();
    expect(specs.some((p) => p.grade === 'B' && /https?:\/\//.test(p.source))).toBe(true);
    // C 級要寫推算方式，不能只有網址
    for (const p of specs) if (p.grade === 'C') expect([id, p.label, p.source.length > 10]).toEqual([id, p.label, true]);
    // D 級不能假裝有來源
    for (const p of specs) if (p.grade === 'D') expect(p.source).toBe('假設，尚無來源');
  });
});

describe('合理性', () => {
  test.each(ids)('%s 重量為正且不過重、外形尺寸合理', (id) => {
    const { doc, R, r } = one(id), box = boundsOf(doc, R, placeAll(doc, R), ['a']);
    expect(r.mass).toBeGreaterThan(0.003); expect(r.mass).toBeLessThan(1);
    for (let i = 0; i < 3; i++) { const size = box.max[i] - box.min[i]; expect(size).toBeGreaterThan(0.008); expect(size).toBeLessThan(0.15); }
  });
  const acts = ids.filter((id) => ACTUATORS.has(EXTRA[id].device!));
  test.each(acts)('%s 馬達方程式說得通', (id) => {
    const s = one(id).r.s, R = s.volts / s.stallCurrent, ke = (s.volts - s.noLoadCurrent * R) / s.noLoadSpeed, stallTorque = s.torquePerAmp * s.stallCurrent - s.friction;
    expect(s.stallCurrent).toBeGreaterThan(s.noLoadCurrent); expect(s.noLoadSpeed).toBeGreaterThan(0); expect(ke).toBeGreaterThan(0);
    expect(stallTorque).toBeGreaterThan(0);
    if (s.continuous !== undefined) expect(stallTorque).toBeGreaterThan(s.continuous);
    if (s.peak !== undefined && s.continuous !== undefined) expect(s.peak).toBeGreaterThan(s.continuous);
    // 理想直流馬達：反電動勢常數與扭力常數同一量級（齒輪效率與量測方式不同，容許 0.3–3 倍）
    expect(s.torquePerAmp / ke).toBeGreaterThan(0.3); expect(s.torquePerAmp / ke).toBeLessThan(3);
    // 空載轉速 × 堵轉扭力 / 4 是最大機械功率，不能超過電功率
    expect((s.noLoadSpeed * stallTorque) / 4).toBeLessThan(s.volts * s.stallCurrent);
    expect(s.tmax).toBeGreaterThan(50);
  });
  test.each(ids.filter((id) => EXTRA[id].device === 'dcmotor'))('%s 編碼器計數 = 馬達軸計數 × 減速比', (id) => {
    const s = one(id).r.s, perMotorRev = s.cpr / s.ratio;
    expect([48, 64].some((n) => Math.abs(perMotorRev - n) < 0.05)).toBe(true);
    // 連續扭力不超過原廠系列建議的最大值（37D 10 kg·cm）
    expect(s.continuous).toBeLessThanOrEqual(10 * KGCM + 1e-9);
  });
  test.each(ids.filter((id) => EXTRA[id].device === 'pwmServo'))('%s 脈寬 1000–2000 µs 落在設計角度內', (id) => {
    const { r } = one(id), half = 500 / r.s.usPerRad;
    expect(half).toBeGreaterThan(30 * (Math.PI / 180)); expect(half).toBeLessThan(100 * (Math.PI / 180));
    expect(r.pins.map((p) => p.name).sort()).toEqual(['GND', 'SIG', 'V+']);
  });
  test.each(ids.filter((id) => EXTRA[id].device === 'busServo'))('%s 有匯流排 ID 與 DATA 腳，供電範圍含額定電壓', (id) => {
    const { r } = one(id), vp = r.pins.find((p) => p.name === 'V+')!;
    expect(r.d.id).toBe(1); expect(r.pins.some((p) => p.name === 'DATA' && p.role === 'bus')).toBe(true);
    if (vp.role !== 'supply') throw new Error('V+ 不是供電腳');
    expect(r.s.volts).toBeGreaterThanOrEqual(vp.min); expect(r.s.volts).toBeLessThanOrEqual(vp.max);
  });
  test.each(ids.filter((id) => EXTRA[id].device === 'battery'))('%s 電池數值說得通', (id) => {
    const s = one(id).r.s, whPerKg = (s.voltage * s.capacity) / s.mass;
    expect(s.full).toBeGreaterThanOrEqual(s.voltage); expect(s.capacity).toBeGreaterThan(0); expect(s.maxCurrent).toBeGreaterThan(0);
    expect(whPerKg).toBeGreaterThan(100); expect(whPerKg).toBeLessThan(300);
    // 最大電流下內阻壓降不能超過標稱電壓的一半
    expect(s.maxCurrent * s.resistance).toBeLessThan(s.voltage / 2);
  });
  test.each(acts)('%s 能編成 MuJoCo 模型並帶關節', (id) => {
    const { doc, R } = one(id), xml = compile(doc, R).xml;
    expect(xml).toContain('j_a');
  });
});
