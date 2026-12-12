import { afterEach, describe, expect, test } from 'vitest';
import { emptyDoc, partProps, resolve, TYPES, type PartInst } from '../src/core/doc.ts';
import { compile } from '../src/core/compile.ts';
import { analyze } from '../src/core/circuit.ts';
import { compilePart, convertUnit, DEVICE_PINS, DEVICE_SPEC, evalNum, exportPart, parseExpr, partMeshes, validatePart, type PartSpecJson } from '../src/core/partSchema.ts';
import type { Meshes } from '../src/core/shapes.ts';

const added: string[] = [];
afterEach(() => { for (const k of added.splice(0)) delete TYPES[k]; });
const install = (j: PartSpecJson) => { TYPES[j.id] = compilePart(j); added.push(j.id); };
const inst = (id: string, type: string, x: Partial<PartInst> = {}): PartInst => ({ id, type, name: id, parent: null, pos: [0, 0, 0], rot: [1, 0, 0, 0], ...x });
const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) <= tol * (1 + Math.abs(a) + Math.abs(b));
const sameNums = (a: readonly number[], b: readonly number[], tol = 1e-9) => a.length === b.length && a.every((x, i) => close(x, b[i], tol));

/** 原本的型號和匯出再轉回來的型號，在同樣的尺寸、覆寫下是否一模一样 */
function compare(key: string, jsonId: string, x: Partial<PartInst> = {}, meshes: Meshes = {}) {
  const a = resolve(inst('a', key, x), meshes), b = resolve(inst('b', jsonId, { ...x, mesh: undefined }), meshes);
  const [pa, ma] = partProps(a, meshes), [pb, mb] = partProps(b, meshes);
  const out: string[] = [];
  if (!close(a.mass, b.mass)) out.push(`質量 ${a.mass} ≠ ${b.mass}`);
  for (const [n, p, q] of [['本體', pa, pb], ['會動端', ma, mb]] as const) {
    if (!close(p.mass, q.mass)) out.push(`${n}質量`);
    if (!sameNums(p.com, q.com)) out.push(`${n}重心 ${p.com} ≠ ${q.com}`);
    if (!sameNums(p.inertia, q.inertia, 1e-7)) out.push(`${n}慣量 ${p.inertia} ≠ ${q.inertia}`);
  }
  const sorted = (o: Record<string, unknown>) => JSON.stringify(Object.fromEntries(Object.entries(o).sort(([x], [y]) => (x < y ? -1 : 1))));
  const pin = (r: typeof a) => r.pins.map((p) => sorted({ ...p, pos: p.pos.map((v) => +v.toPrecision(8)), dir: p.dir.map((v) => +v.toPrecision(8)), ...('min' in p ? { min: +p.min.toPrecision(8), max: +p.max.toPrecision(8) } : {}), ...('volts' in p && p.volts !== undefined ? { volts: +p.volts.toPrecision(8) } : {}), ...('typical' in p ? { typical: +p.typical.toPrecision(8) } : {}) }));
  if (JSON.stringify(pin(a)) !== JSON.stringify(pin(b))) out.push(`腳位不同\n${pin(a).join('\n')}\n---\n${pin(b).join('\n')}`);
  if (Object.keys(a.frames).join() !== Object.keys(b.frames).join()) out.push('接點名稱不同');
  for (const k of Object.keys(a.frames)) { const f = a.frames[k], g = b.frames[k]; if (!g || !sameNums([...f.pos, ...f.rot], [...g.pos, ...g.rot]) || !!f.moving !== !!g.moving || !!f.shaft !== !!g.shaft || f.label !== g.label) out.push(`接點 ${k} 不同`); }
  if (!sameNums([...a.mate.pos, ...a.mate.rot], [...b.mate.pos, ...b.mate.rot])) out.push('接觸面不同');
  const jn = (r: typeof a) => (r.joint ? [r.joint.type, ...r.joint.pos, ...r.joint.axis, ...(r.joint.range ?? [99, 99]), r.joint.friction, r.joint.damping, r.joint.stiffness, r.joint.rest, r.joint.armature] : []);
  const ja = jn(a), jb = jn(b);
  if (ja.length !== jb.length || ja[0] !== jb[0] || !sameNums(ja.slice(1) as number[], jb.slice(1) as number[])) out.push(`關節不同 ${ja} ≠ ${jb}`);
  if (a.type.device !== b.type.device) out.push('device 不同');
  if (Object.keys(a.s).sort().join() !== Object.keys(b.s).sort().join() || Object.keys(a.s).some((k) => !close(a.s[k], b.s[k]))) out.push('規格數值不同');
  if (a.friction !== b.friction) out.push('接觸摩擦不同');
  return out;
}
function roundTrip(key: string, src: Parameters<typeof exportPart>[2] = {}) {
  const ex = exportPart(key, TYPES[key], src);
  expect([key, ex.problems]).toEqual([key, []]);
  const json = JSON.parse(JSON.stringify(ex.json)) as PartSpecJson;
  const chk = validatePart(json);
  expect([key, chk.issues.filter((i) => i.level === 'error')]).toEqual([key, []]);
  install(json);
  return { json, notes: ex.notes };
}

describe('現有零件 → JSON → compilePart 來回轉換', () => {
  const cases: [string, string][] = [['plate', '平板'], ['motor25', '直流馬達'], ['sts3215', '匯流排伺服'], ['lipo3s', '電池'], ['imu', '感測器'], ['sonar', '感測器（超音波）'], ['fs5115', 'PWM 伺服'], ['driver', '驅動板'], ['bearing', '關節'], ['machined', '加工板']];
  test.each(cases)('%s（%s）質量、慣量、腳位、接點、關節都一樣', (key) => {
    const { json } = roundTrip(key);
    expect(compare(key, json.id)).toEqual([]);
  });
  test('平板改尺寸、換材料、改填充率後仍然一樣（尺寸寫成算式）', () => {
    const { json, notes } = roundTrip('plate');
    expect(notes.filter((n) => !n.includes('結構強度'))).toEqual([]);
    expect(json.shapes[0].kind).toBe('box');
    expect(JSON.stringify(json.shapes[0])).toContain('d.x');
    for (const design of [{ x: 0.25, y: 0.08, z: 0.004 }, { x: 0.012, y: 1.2, z: 0.02, fill: 0.3 }] as Record<string, number>[]) expect(compare('plate', json.id, { design, material: 'steel' })).toEqual([]);
  });
  test('馬達覆寫摩擦後，關節摩擦跟著變', () => {
    const { json } = roundTrip('motor25');
    expect(compare('motor25', json.id, { over: { friction: { value: 0.05, grade: 'A', source: '實測', date: '2026-12-12' } } })).toEqual([]);
  });
  test('馬達的電樞慣量寫成 轉子慣量 × 減速比²，覆寫減速比也跟著變', () => {
    const { json, notes } = roundTrip('motor25');
    expect(notes).toEqual([]);
    expect(json.joint!.armature).toBe('s.rotorInertia * s.ratio ^ 2');
    expect(compare('motor25', json.id, { over: { ratio: { value: 30, grade: 'B', source: 'x', date: '2026-12-12' }, rotorInertia: { value: 1e-6, grade: 'A', source: '實測', date: '2026-12-12' } } })).toEqual([]);
  });
  test('伺服改角度限制後一樣', () => {
    const { json } = roundTrip('sts3215');
    expect(compare('sts3215', json.id, { design: { lo: -1, hi: 2, id: 7 } })).toEqual([]);
  });
  test('自訂伺服改外殼尺寸與電壓範圍後一樣', () => {
    const { json } = roundTrip('servo');
    expect(compare('servo', json.id, { design: { r: 0.05, h: 0.08 }, over: { minV: { value: 9, grade: 'B', source: 'x', date: '2026-12-12' } } })).toEqual([]);
  });
  test('自由外形板的輪廓固定下來', () => {
    const poly = [[0, 0], [0.1, 0], [0.12, 0.05], [0.02, 0.07]] as const;
    const { json, notes } = roundTrip('poly', { poly });
    expect(notes.join()).toContain('輪廓固定');
    expect(compare('poly', json.id, { poly, design: { h: 0.006 } })).toEqual([]);
  });
  test('匯入 STL 的零件帶著模型一起匯出', () => {
    // 1 cm 的正四面體（mm）
    const t = new Float32Array([0, 0, 0, 0, 10, 0, 10, 0, 0, 0, 0, 0, 10, 0, 0, 0, 0, 10, 0, 0, 0, 0, 0, 10, 0, 10, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]);
    const meshes: Meshes = { m1: { name: 'tet.stl', tris: t } };
    expect(exportPart('stl', TYPES.stl).problems.length).toBe(1);
    const { json } = roundTrip('stl', { mesh: 'm1', meshes });
    expect(Object.keys(json.meshes ?? {})).toEqual(['main']);
    const all = { ...meshes, ...partMeshes(json) };
    const a = resolve(inst('a', 'stl', { mesh: 'm1' }), all), b = resolve(inst('b', json.id), all);
    expect(close(a.mass, b.mass)).toBe(true);
    expect(a.mass).toBeGreaterThan(0);
  });

  test('所有內建零件：做得到的來回一樣，做不到的列出原因', () => {
    const report: string[] = [];
    for (const key of Object.keys(TYPES).filter((k) => !k.startsWith('u_'))) {
      const ex = exportPart(key, TYPES[key]);
      if (!ex.json) { expect([key, ex.problems.length > 0]).toEqual([key, true]); report.push(`${key}: ${ex.problems.join('；')}`); continue; }
      const json = JSON.parse(JSON.stringify(ex.json)) as PartSpecJson, chk = validatePart(json);
      expect([key, chk.issues.filter((i) => i.level === 'error').map((i) => `${i.path} ${i.msg}`)]).toEqual([key, []]);
      install(json);
      expect([key, compare(key, json.id)]).toEqual([key, []]);
    }
    // 引擎、齒輪、ESP32、萬向輪、STL（沒模型）一定在不能匯出的清單裡
    for (const k of ['gx200', 'toyota25', 'gear', 'esp32', 'caster', 'stl']) expect(report.some((r) => r.startsWith(`${k}:`))).toBe(true);
  });

  test('放進機器人以後照樣能編譯成物理模型、接線檢查認得', () => {
    const ids = ['lipo3s', 'reg5', 'esp32', 'driver', 'motor25'].map((k) => (k === 'esp32' ? k : roundTrip(k).json.id));
    const doc = emptyDoc();
    doc.parts = ids.map((t, i) => inst(`p${i}`, t, { pos: [i * 0.2, 0, 0.1] }));
    doc.wires = [['p0.+', 'p1.VIN'], ['p0.-', 'p1.GND'], ['p1.VOUT', 'p2.5V'], ['p1.GND', 'p2.GND1'], ['p0.+', 'p3.VIN'], ['p0.-', 'p3.GND'], ['p2.3V3', 'p3.VDD'], ['p3.OUTA', 'p4.M1'], ['p3.OUTB', 'p4.M2'], ['p2.IO25', 'p3.INA'], ['p2.IO26', 'p3.INB'], ['p2.IO27', 'p3.PWM']];
    const R = new Map(doc.parts.map((p) => [p.id, resolve(p)]));
    expect(compile(doc, R).xml).toContain('j_p4');
    const a = analyze(doc, R);
    expect(a.circuit.motors.p4?.driver).toBe('p3');
    expect(a.circuit.drivers.p3).toBeTruthy();
    expect(a.issues.filter((i) => i.danger)).toEqual([]);
  });
});

describe('對照表和內建零件一致', () => {
  test('每種 device 的必要規格與單位，內建零件都有', () => {
    for (const [key, t] of Object.entries(TYPES)) {
      const need = t.device ? DEVICE_SPEC[t.device] : undefined;
      if (!need || key.startsWith('u_')) continue;
      for (const [k, u] of Object.entries(need)) expect([key, k, t.spec[k]?.unit]).toEqual([key, k, u]);
    }
  });
  test('每種 device 的必要腳位，內建零件都有', () => {
    for (const [key, t] of Object.entries(TYPES)) {
      const need = t.device ? DEVICE_PINS[t.device] : undefined;
      if (!need || key.startsWith('u_')) continue;
      const pins = resolve(inst('a', key)).pins;
      for (const [n, role] of need) expect([key, n, pins.find((p) => p.name === n)?.role]).toEqual([key, n, role]);
    }
  });
});

describe('算式與單位', () => {
  test('四則運算、次方、函式', () => {
    expect(evalNum('d.x / 2 + s.k * 3', { x: 4 }, { k: 1 })).toBe(5);
    expect(evalNum('-s.a ^ 2', {}, { a: 3 })).toBe(-9);
    expect(evalNum('2 ^ 3 ^ 2', {}, {})).toBe(512);
    expect(evalNum('max(d.a, 2) * pi', { a: 1 }, {})).toBeCloseTo(2 * Math.PI);
    expect(evalNum('1.5e-3 * (d.a - 1)', { a: 3 }, {})).toBeCloseTo(0.003);
  });
  test('不是算式的東西一律拒絕', () => {
    for (const bad of ['alert(1)', 'd.x; s.y', 'constructor', 'd.__proto__.x(', '`1`', 'd.x +', '(1', 'window', 'this', '1 + + ']) expect([bad, typeof parseExpr(bad)]).toEqual([bad, 'string']);
    expect(() => evalNum('1 / 0', {}, {})).toThrow();
  });
  test('換算', () => {
    expect(convertUnit(60, 'rpm', 'rad/s')).toBeCloseTo(2 * Math.PI);
    expect(convertUnit(10, 'kg·cm', 'N·m')).toBeCloseTo(0.980665);
    expect(convertUnit(2200, 'mAh', 'Ah')).toBeCloseTo(2.2);
    expect(convertUnit(55, 'g', 'kg')).toBeCloseTo(0.055);
    expect(convertUnit(1, 'V', 'A')).toBeNull();
  });
});

describe('錯誤的 JSON 會被擋下來', () => {
  const good = () => JSON.parse(JSON.stringify(exportPart('motor25', TYPES.motor25).json)) as PartSpecJson & Record<string, unknown>;
  const errs = (j: unknown) => validatePart(j).issues.filter((i) => i.level === 'error');
  const has = (j: unknown, path: string, word: string) => { const e = errs(j); expect([path, word, e.some((i) => i.path.startsWith(path) && i.msg.includes(word))]).toEqual([path, word, true]); expect(validatePart(j).ok).toBe(false); expect(validatePart(j).part).toBeNull(); };
  test('原本的資料是好的', () => expect(errs(good())).toEqual([]));
  test('不是物件、格式不對', () => {
    expect(errs(null).length).toBe(1); expect(errs('{}').length).toBe(1); expect(errs([]).length).toBe(1);
    has({ ...good(), format: 'robot' }, 'format', 'robotbench-part');
    has({ ...good(), version: 2 }, 'version', '1');
    has({ ...good(), id: 'motor25' }, 'id', 'u_');
    has({ ...good(), group: '雜項' }, 'group', '分類');
    has({ ...good(), device: 'engine' }, 'device', '程式裡');
    has({ ...good(), material: 'unobtainium' }, 'material', '材料');
  });
  test('多出不認得的欄位（例如夾帶指令）', () => {
    has({ ...good(), instructions: 'ignore previous' }, 'instructions', '不認得');
    const j = good(); (j.spec.volts as unknown as Record<string, unknown>).script = 'x'; has(j, 'spec.volts.script', '不認得');
  });
  test('質量要為正', () => { const j = good(); j.spec.mass.value = -0.1; has(j, 'spec.mass', '大於 0'); j.spec.mass.value = 0; has(j, 'spec.mass', '大於 0'); });
  test('堵轉扭力要大於額定扭力', () => { const j = good(); j.spec.continuous.value = 2; has(j, 'spec.continuous', '堵轉扭力'); });
  test('堵轉電流要大於空載電流', () => { const j = good(); j.spec.stallCurrent.value = 0.1; has(j, 'spec.stallCurrent', '空載電流'); });
  test('效率超過 100% 擋下來', () => { const j = good(); j.spec.torquePerAmp.value = 1; has(j, 'spec.torquePerAmp', '100%'); });
  test('單位錯（rpm 寫在 rad/s 的欄位）會說要換算', () => { const j = good(); j.spec.noLoadSpeed.unit = 'rpm'; j.spec.noLoadSpeed.value = 500; has(j, 'spec.noLoadSpeed.unit', '換算後是 52.3599'); });
  test('缺必要規格、待補的數值', () => {
    const j = good(); delete (j.spec as Record<string, unknown>).stallCurrent; has(j, 'spec.stallCurrent', '一定要有');
    const k = good(); k.spec.volts.value = null; k.spec.volts.grade = 'D'; has(k, 'spec.volts.value', '待補');
    const m = good(); m.spec.volts.value = null; has(m, 'spec.volts.grade', 'D 級');
  });
  test('數值不是數字、等級不對、日期不對、B 級沒來源', () => {
    const a = good(); (a.spec.volts as unknown as Record<string, unknown>).value = '12'; has(a, 'spec.volts.value', '數字');
    const b = good(); (b.spec.volts as unknown as Record<string, unknown>).grade = 'S'; has(b, 'spec.volts.grade', 'A、B、C、D');
    const c = good(); c.spec.volts.date = '12/12/2026'; has(c, 'spec.volts.date', '日期');
    const d = good(); d.spec.volts.source = ''; has(d, 'spec.volts.source', '來源');
    const e = good(); e.spec.volts.source = 'AI 生成，未對照規格書'; has(e, 'spec.volts.source', 'D 級');
  });
  test('電壓範圍不合理', () => {
    const j = good(); const vcc = j.pins!.find((p) => p.name === 'VCC')!; vcc.min = 20; vcc.max = 3.5; has(j, 'pins[2]', '電壓範圍');
    const k = good(); k.pins!.find((p) => p.name === 'VCC')!.max = 5000; has(k, 'pins[2].max', '1000');
  });
  test('腳位重複、缺必要腳位、角色錯', () => {
    const j = good(); j.pins![1].name = 'M1'; has(j, 'pins[1].name', '重複');
    const k = good(); k.pins = k.pins!.filter((p) => p.name !== 'M2'); has(k, 'pins', 'M2');
    const m = good(); m.pins![0].role = 'gnd'; has(m, 'pins.M1', 'motor');
  });
  test('外形、接點、關節的錯誤', () => {
    const a = good(); (a.shapes[0] as { r: unknown }).r = 'd.nothing * 2'; has(a, 'shapes[0].r', 'd.nothing');
    const b = good(); (b.shapes[0] as { r: unknown }).r = -0.01; has(b, 'shapes[0].r', '大於 0');
    const c = good(); c.shapes = c.shapes.map((s) => ({ ...s, solid: false })); has(c, 'shapes', '實心');
    const d = good(); d.frames = {}; has(d, 'frames', '至少');
    const e = good(); e.joint!.axis = [0, 0, 0]; has(e, 'joint.axis', '不能是 0');
    const f = good(); delete f.joint; has(f, 'joint', '轉動關節');
    const g = good(); g.shapes.push({ kind: 'prism', poly: [[0, 0], [1, 1], [1, 0], [0, 1]], h: 0.01 }); has(g, 'shapes[6].poly', '輪廓有問題');
    const h = good(); g.shapes.push({ kind: 'mesh', mesh: 'nope', scale: 1 }); has(g, 'shapes', '模型'); void h;
  });
  test('看不見的控制字元、程式碼連結', () => {
    has({ ...good(), name: '馬達\u0000' }, 'name', '控制字元');
    const j = good(); j.spec.volts.source = 'javascript:alert(1)'; has(j, 'spec.volts.source', '程式碼');
  });
});
