import { afterEach, describe, expect, test } from 'vitest';
import { resolve, TYPES, type PartInst } from '../src/core/doc.ts';
import { motorConstants } from '../src/core/sim.ts';
import { compilePart, exportPart, partMeshes, validatePart, type PartSpecJson } from '../src/core/partSchema.ts';
import {
  blanksOf, bodyFrom, candidatesToValues, ESSENTIAL, extractSpecs, fromDraft, missingFor, newPartId, parsePartFile, parseTable, partFileText, partFromStl, tableCandidates, TEMPLATE_DEVICES,
  type Candidate, type DraftValue, type PartDraft,
} from '../src/core/partImport.ts';
import type { DeviceKind } from '../src/core/types.ts';

const added: string[] = [];
afterEach(() => { for (const k of added.splice(0)) delete TYPES[k]; });
const inst = (type: string, x: Partial<PartInst> = {}): PartInst => ({ id: 'a', type, name: 'a', parent: null, pos: [0, 0, 0], rot: [1, 0, 0, 0], ...x });
const errors = (j: unknown) => validatePart(j).issues.filter((i) => i.level === 'error');
const pick = (c: Candidate[], key: string) => c.filter((x) => x.key === key).map((x) => x.value);
const origin = { kind: 'import' as const, at: '2026-12-12' };
const SRC = 'https://example.com/datasheet.pdf';

describe('規格書文字擷取', () => {
  // 仿照常見英文產品頁寫法，數值是測試用的
  const motorText = `Gear ratio: 20.4:1
Free-run speed @ 12V: 500 RPM
Free-run current @ 12V: 0.22 A
Stall current @ 12V: 5 A
Stall torque @ 12V: 4.2 kg·cm
Rated torque: 1.5 kg·cm
Size: 25D x 65L mm
Weight: 98 g
Encoder: 48 CPR on the motor shaft`;
  test('英文馬達規格：轉速、電流、扭力、重量、減速比都抓到並換成 SI', () => {
    const c = extractSpecs(motorText, 'dcmotor');
    expect(pick(c, 'noLoadSpeed')[0]).toBeCloseTo((500 * Math.PI) / 30, 4);
    expect(pick(c, 'noLoadCurrent')).toEqual([0.22]);
    expect(pick(c, 'stallCurrent')).toEqual([5]);
    expect(pick(c, 'stallTorque')[0]).toBeCloseTo(4.2 * 0.0980665, 6);
    expect(pick(c, 'ratedTorque')[0]).toBeCloseTo(1.5 * 0.0980665, 6);
    expect(pick(c, 'mass')).toEqual([0.098]);
    expect(pick(c, 'ratio')).toEqual([20.4]);
    // 12V 出現在轉速那一行，不能被當成堵轉電流
    expect(pick(c, 'stallCurrent')).not.toContain(12);
    for (const x of c) expect(x.quote.length).toBeGreaterThan(0);
  });
  test('中文伺服規格：電壓範圍、0.2 s/60°、kg·cm、尺寸', () => {
    const text = `工作電壓：6.0~8.4V
空載轉速：0.16 sec/60°（7.4V）
堵轉扭力：30 kg·cm（7.4V）
堵轉電流：2.7 A
空載電流：180 mA
尺寸：45.2 x 24.7 x 35 mm
重量：55 g`;
    const c = extractSpecs(text, 'busServo');
    expect(pick(c, 'minV')).toEqual([6]);
    expect(pick(c, 'maxV')).toEqual([8.4]);
    expect(pick(c, 'noLoadSpeed')[0]).toBeCloseTo(Math.PI / 3 / 0.16, 4);
    expect(pick(c, 'stallTorque')[0]).toBeCloseTo(30 * 0.0980665, 5);
    expect(pick(c, 'noLoadCurrent')).toEqual([0.18]);
    expect(pick(c, 'length')).toEqual([0.0452]);
    expect(pick(c, 'width')).toEqual([0.0247]);
    expect(pick(c, 'height')).toEqual([0.035]);
    expect(pick(c, 'mass')).toEqual([0.055]);
  });
  test('電池與降壓模組', () => {
    const b = extractSpecs('Capacity: 2200mAh\nVoltage: 11.1V\nDischarge rate: 30C\nWeight: 171.5g\nDimensions: 106.5 x 35 x 21.5 mm', 'battery');
    expect(pick(b, 'capacity')).toEqual([2.2]); expect(pick(b, 'voltage')).toEqual([11.1]); expect(pick(b, 'cRate')).toEqual([30]); expect(pick(b, 'mass')).toEqual([0.1715]);
    const r = extractSpecs('Input voltage: 4.5 V to 36 V\nOutput voltage: 5 V\nMaximum output current: 1 A\nEfficiency: 85% to 95%', 'regulator');
    expect(pick(r, 'minIn')).toEqual([4.5]); expect(pick(r, 'maxIn')).toEqual([36]); expect(pick(r, 'out')).toEqual([5]); expect(pick(r, 'maxCurrent')).toEqual([1]);
  });
  test('溫度不會被當成角度、沒有標籤的數字不亂猜', () => {
    const c = extractSpecs('Operating temperature: -10~60°C\nModel 2021 rev 3', 'dcmotor');
    expect(c).toEqual([]);
  });
});

describe('表格與 CSV', () => {
  test('每列一個欄位的 CSV（單位在第三欄、有引號）', () => {
    const rows = parseTable('名稱,數值,單位\n額定電壓,12,V\n"空載轉速",500,rpm\n堵轉電流,5,A\n"堵轉扭力",4.2,kg·cm\n重量,98,g');
    expect(rows.length).toBe(6);
    const c = tableCandidates(rows, 'dcmotor');
    expect(pick(c, 'volts')).toEqual([12]);
    expect(pick(c, 'noLoadSpeed')[0]).toBeCloseTo(52.3599, 3);
    expect(pick(c, 'stallCurrent')).toEqual([5]);
    expect(pick(c, 'mass')).toEqual([0.098]);
  });
  test('從試算表貼上的寬表（第一列是欄位名，單位在括號裡）', () => {
    const rows = parseTable('型號\t堵轉扭力 (kg·cm)\t空載轉速 (rpm)\t重量 (g)\nXYZ-1\t15.5\t50\t62\nXYZ-2\t20\t45\t70');
    const c = tableCandidates(rows, 'pwmServo', 2);
    expect(pick(c, 'stallTorque')[0]).toBeCloseTo(20 * 0.0980665, 5);
    expect(pick(c, 'mass')).toEqual([0.07]);
  });
  test('Markdown 表格', () => {
    const rows = parseTable('| 項目 | 數值 |\n|---|---|\n| 容量 | 5000 mAh |\n| 重量 | 400 g |');
    expect(rows).toEqual([['項目', '數值'], ['容量', '5000 mAh'], ['重量', '400 g']]);
    expect(pick(tableCandidates(rows, 'battery'), 'capacity')).toEqual([5]);
  });
});

/** 每種範本都給齊資料 */
const FULL: Record<string, DraftValue[]> = {
  '': [{ key: 'mass', value: 0.05, unit: 'kg' }],
  dcmotor: [['volts', 12, 'V'], ['noLoadSpeed', 52.36, 'rad/s'], ['noLoadCurrent', 0.22, 'A'], ['stallCurrent', 5, 'A'], ['stallTorque', 0.41, 'N·m'], ['ratio', 20.4, ':1'], ['mass', 0.098, 'kg'], ['ratedTorque', 0.15, 'N·m'], ['minV', 3.5, 'V'], ['maxV', 20, 'V'], ['cpr', 979.6, 'count/rev']].map(([key, value, unit]) => ({ key, value, unit }) as DraftValue),
  pwmServo: [['volts', 6, 'V'], ['minV', 4.8, 'V'], ['maxV', 6.2, 'V'], ['noLoadSpeed', 5.236, 'rad/s'], ['noLoadCurrent', 0.2, 'A'], ['stallCurrent', 2.5, 'A'], ['stallTorque', 1.5, 'N·m'], ['mass', 0.06, 'kg']].map(([key, value, unit]) => ({ key, value, unit }) as DraftValue),
  busServo: [['volts', 12, 'V'], ['minV', 6, 'V'], ['maxV', 12.6, 'V'], ['noLoadSpeed', 4.7, 'rad/s'], ['noLoadCurrent', 0.2, 'A'], ['stallCurrent', 2.7, 'A'], ['stallTorque', 2.9, 'N·m'], ['mass', 0.055, 'kg']].map(([key, value, unit]) => ({ key, value, unit }) as DraftValue),
  battery: [['voltage', 11.1, 'V'], ['full', 12.6, 'V'], ['capacity', 2.2, 'Ah'], ['resistance', 0.05, 'Ω'], ['maxCurrent', 66, 'A'], ['mass', 0.17, 'kg']].map(([key, value, unit]) => ({ key, value, unit }) as DraftValue),
  regulator: [['out', 5, 'V'], ['maxCurrent', 3, 'A'], ['minIn', 6, 'V'], ['maxIn', 36, 'V'], ['mass', 0.005, 'kg']].map(([key, value, unit]) => ({ key, value, unit }) as DraftValue),
  driver: [['minV', 5.5, 'V'], ['maxV', 24, 'V'], ['logicMin', 2.5, 'V'], ['logicMax', 5.5, 'V'], ['continuous', 12, 'A'], ['peak', 30, 'A'], ['resistance', 0.036, 'Ω'], ['mass', 0.0065, 'kg']].map(([key, value, unit]) => ({ key, value, unit }) as DraftValue),
  imu: [['minV', 2.5, 'V'], ['maxV', 5.5, 'V'], ['gyroNoise', 0.0038, 'dps/√Hz'], ['accelNoise', 7e-5, 'g/√Hz'], ['gyroBias', 1, 'dps'], ['accelBias', 0.02, 'g'], ['mass', 0.0006, 'kg']].map(([key, value, unit]) => ({ key, value, unit }) as DraftValue),
  sonar: [['minV', 4.5, 'V'], ['maxV', 5.5, 'V'], ['range', 4, 'm'], ['min', 0.02, 'm'], ['angle', 0.26, 'rad'], ['noise', 0.0015, 'm'], ['mass', 0.0085, 'kg']].map(([key, value, unit]) => ({ key, value, unit }) as DraftValue),
  switch: [{ key: 'force', value: 0.6, unit: 'N' }, { key: 'mass', value: 0.002, unit: 'kg' }],
};
describe('範本：草稿 → 零件 JSON', () => {
  test.each(TEMPLATE_DEVICES.map((d) => [d ?? '']))('%s：資料齊全時通過檢查、能放進機器人', (dev) => {
    const device = (dev || null) as DeviceKind | null;
    const draft: PartDraft = { name: `測試 ${dev}`, model: device ? 'TEST-1' : undefined, device, values: FULL[dev], body: device === 'dcmotor' ? { shape: 'cyl', d: 0.025, h: 0.065 } : { shape: 'box', x: 0.04, y: 0.02, z: 0.03 }, encoder: true };
    const { json } = fromDraft(draft, { id: newPartId(draft.name), grade: 'B', source: SRC, date: '2026-12-12', origin });
    const e = errors(JSON.parse(JSON.stringify(json)));
    expect([dev, e.map((i) => `${i.path} ${i.msg}`)]).toEqual([dev, []]);
    TYPES[json.id] = compilePart(json); added.push(json.id);
    const r = resolve(inst(json.id));
    expect(r.mass).toBeGreaterThan(0);
    expect(blanksOf(json)).toEqual([]);
    // 規格書來的數值是 B 級，推算的是 C 級，程式假設的是 D 級
    for (const p of Object.values(json.spec)) expect(['B', 'C', 'D']).toContain(p.grade);
  });
  test('直流馬達：由堵轉扭力與電流推出每安培扭力（C 級），馬達方程式合理', () => {
    const { json } = fromDraft({ name: 'M', device: 'dcmotor', values: FULL.dcmotor, body: { shape: 'cyl', d: 0.025, h: 0.065 } }, { id: 'u_m', grade: 'B', source: SRC, date: '2026-12-12', origin });
    expect(json.spec.torquePerAmp.grade).toBe('C');
    expect(json.spec.torquePerAmp.value).toBeCloseTo(0.41 / (5 - 0.22), 5);
    expect(json.spec.volts.grade).toBe('B');
    expect(json.spec.rotorInertia.grade).toBe('D');
    TYPES.u_m = compilePart(json); added.push('u_m');
    const r = resolve(inst('u_m')), k = motorConstants(r.s);
    expect(k.resistance).toBeCloseTo(12 / 5);
    expect(k.kt).toBeLessThan(k.ke);
    expect(r.joint!.armature).toBeCloseTo(r.s.rotorInertia * 20.4 ** 2);
  });
  test('缺必要數值：留空待補，檢查會擋下，說明要補什麼', () => {
    const values = FULL.dcmotor.filter((v) => v.key !== 'stallCurrent' && v.key !== 'mass');
    expect(missingFor('dcmotor', values).map((m) => m.key)).toEqual(['stallCurrent', 'mass']);
    const { json } = fromDraft({ name: 'M', device: 'dcmotor', values, body: null }, { id: 'u_m2', grade: 'B', source: SRC, date: '2026-12-12', origin });
    expect(blanksOf(json).map((b) => b.key).sort()).toEqual(['friction', 'mass', 'stallCurrent', 'torquePerAmp'].sort());
    const e = errors(json).map((i) => i.msg).join('\n');
    expect(e).toContain('堵轉電流');
    expect(e).toContain('待補');
    expect(validatePart(json).ok).toBe(false);
    // 預覽仍然建得出外形（待補當 0）
    expect(() => compilePart(json).build({ d: {}, s: Object.fromEntries(Object.keys(json.spec).map((k) => [k, 0])), poly: [], mesh: null, meshes: {}, look: 'alu' })).not.toThrow();
  });
  test('ESSENTIAL 只列範本認得的 device', () => {
    for (const d of Object.keys(ESSENTIAL)) expect(TEMPLATE_DEVICES.map((x) => x ?? '')).toContain(d);
  });
  test('外形尺寸來自擷取的長寬高', () => {
    expect(bodyFrom([{ key: 'length', value: 0.04, unit: 'm' }, { key: 'width', value: 0.02, unit: 'm' }, { key: 'height', value: 0.03, unit: 'm' }], 'pwmServo')).toEqual({ shape: 'box', x: 0.04, y: 0.02, z: 0.03 });
    expect(bodyFrom([{ key: 'diameter', value: 0.025, unit: 'm' }, { key: 'length', value: 0.06, unit: 'm' }], 'dcmotor')).toEqual({ shape: 'cyl', d: 0.025, h: 0.06 });
  });
  test('擷取 → 確認 → 建零件，原文寫進備註', () => {
    const c = extractSpecs('Stall current: 5 A\nWeight: 98 g', 'dcmotor');
    const v = candidatesToValues(c, SRC);
    const { json } = fromDraft({ name: 'M', device: 'dcmotor', values: v }, { id: 'u_m3', grade: 'B', source: SRC, date: '2026-12-12', origin });
    expect(json.spec.stallCurrent.note).toContain('Stall current: 5 A');
    expect(json.spec.mass.value).toBe(0.098);
  });
});

describe('STL', () => {
  // 10 mm 的正立方體，12 個三角形，向外
  const cube = (() => {
    const v = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10]];
    const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
    return f.map((t) => `facet normal 0 0 0\nouter loop\n${t.map((i) => `vertex ${v[i].join(' ')}`).join('\n')}\nendloop\nendfacet`).join('\n');
  })();
  const buf = (s: string) => new TextEncoder().encode(`solid c\n${s}\nendsolid c`).buffer as ArrayBuffer;
  test('封閉的模型：體積 × PLA 密度，接點在外框六面', () => {
    const r = partFromStl(buf(cube), { id: 'u_cube', name: '方塊', fileName: 'cube.stl', scale: 0.001, material: 'pla', date: '2026-12-12' });
    expect(r.problems).toEqual([]);
    expect(errors(r.json)).toEqual([]);
    TYPES.u_cube = compilePart(r.json!); added.push('u_cube');
    const res = resolve(inst('u_cube'), partMeshes(r.json!));
    expect(res.mass).toBeCloseTo(1e-6 * 1240, 6);
    expect(res.frames.top.pos[2]).toBeCloseTo(0.01);
    expect(res.frames.front.pos[0]).toBeCloseTo(0.01);
    expect(Object.keys(r.meshes)).toEqual(['forge_u_cube_main']);
  });
  test('填實際重量時用填的值', () => {
    const r = partFromStl(buf(cube), { id: 'u_cube2', name: '方塊', scale: 0.001, mass: { kg: 0.0042, grade: 'A', source: '電子秤量 3 個平均' }, date: '2026-12-12' });
    TYPES.u_cube2 = compilePart(r.json!); added.push('u_cube2');
    expect(resolve(inst('u_cube2'), partMeshes(r.json!)).mass).toBe(0.0042);
    expect(r.json!.spec.mass.grade).toBe('A');
  });
  test('開口的模型給警告；壞檔、平面被擋', () => {
    const open = cube.split('facet').slice(0, 11).join('facet');
    const r = partFromStl(buf(open), { id: 'u_o', name: 'o', scale: 0.001 });
    expect(r.notes.join()).toContain('不是封閉');
    expect(partFromStl(new TextEncoder().encode('hello').buffer as ArrayBuffer, { id: 'u_x', name: 'x', scale: 0.001 }).problems.length).toBe(1);
    const flat = 'facet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet';
    expect(partFromStl(buf(flat), { id: 'u_f', name: 'f', scale: 0.001 }).problems.join()).toContain('平的');
  });
});

describe('零件檔', () => {
  const one = () => JSON.parse(JSON.stringify(exportPart('plate', TYPES.plate).json)) as PartSpecJson;
  test('單一零件、零件包都讀得回來', () => {
    const a = one(), b = { ...one(), id: 'u_plate2' };
    expect(parsePartFile(partFileText([a])).results.map((r) => r.ok)).toEqual([true]);
    expect(parsePartFile(partFileText([a, b])).results.map((r) => r.ok)).toEqual([true, true]);
  });
  test('壞檔、機器人檔、壞零件', () => {
    expect(parsePartFile('{oops').error).toContain('JSON');
    expect(parsePartFile(JSON.stringify({ format: 'robotbench', version: 2, parts: [] })).error).toContain('機器人檔案');
    const bad = { ...one(), spec: { mass: { label: '重量', value: -1, unit: 'kg', grade: 'B', source: 'x', date: '2026-12-12' } } };
    const r = parsePartFile(JSON.stringify(bad)).results[0];
    expect(r.ok).toBe(false);
  });
  test('新的型號鍵不會和內建撞名', () => {
    const id = newPartId('Pololu 25D 馬達');
    expect(id).toMatch(/^u_pololu_25d_[a-z0-9]{1,5}$/);
    expect(id in TYPES).toBe(false);
  });
});
