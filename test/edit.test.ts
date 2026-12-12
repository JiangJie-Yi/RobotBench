import { describe, expect, test } from 'vitest';
import { attach, duplicate, extract, insert, mateFaces, mirror, removeParts, reshape } from '../src/core/edit.ts';
import { boundsOf, fromJson, massOf, partById, placeAll, resolveAll, sanitizeDoc, toJson, TYPES, type Doc } from '../src/core/doc.ts';
import { bomRows, costPerRobot, paramRows, toMeasure } from '../src/core/bom.ts';
import { Maker, pose } from '../src/core/maker.ts';
import { migrateV1 } from '../src/core/migrate.ts';
import { analyze } from '../src/core/circuit.ts';
import { carDoc } from '../src/examples/car.ts';
import { EXAMPLES } from '../src/examples/index.ts';

const at = (d: Doc, id: string) => placeAll(d, resolveAll(d)).get(id)!.body;
function chassis() {
  const m = new Maker('底盤');
  m.add('base', 'plate', { design: { x: 0.2, y: 0.2, z: 0.004 }, world: pose(0, 0, 0.1) });
  m.add('armL', 'bearing', { name: '左臂', on: ['base', 'left'], design: { limited: 1, lo: -0.2, hi: 1 } });
  m.add('link', 'plate', { on: ['armL', 'shaft'], design: { x: 0.08, y: 0.02, z: 0.01 } });
  return m.doc;
}
describe('編輯', () => {
  test('改接到別的零件，世界位置不變；不能接到自己的子零件', () => {
    const d = chassis(), w = at(d, 'link'), n = attach(d, 'link', { part: 'base', frame: 'top' }), v = at(n, 'link');
    w.pos.forEach((x, i) => expect(v.pos[i]).toBeCloseTo(x, 12));
    expect(attach(d, 'base', { part: 'link', frame: 'top' })).toBe(d);
  });
  test('左右鏡射：位置對稱、重心回到中線、關節範圍與姿勢反號', () => {
    const d0 = { ...chassis(), pose: { armL: 0.5 } }, { doc, ids } = mirror(d0, ['armL']), R = resolveAll(doc), P = placeAll(doc, R), n = ids[0], other = doc.parts.find((p) => p.parent?.part === n)!.id;
    expect(partById(doc, n)!.name).toBe('右臂');
    const a = massOf(doc, R, P, ['link']).com, b = massOf(doc, R, P, [other]).com;
    expect(b[0]).toBeCloseTo(a[0], 9); expect(b[1]).toBeCloseTo(-a[1], 9); expect(b[2]).toBeCloseTo(a[2], 9);
    expect(massOf(doc, R, P, R.keys()).com[1]).toBeCloseTo(0, 9);
    expect([R.get(n)!.d.lo, R.get(n)!.d.hi]).toEqual([-1, 0.2]);
  });
  test('加厚裝好的零件時接觸面不動', () => {
    const m = new Maker('x'); m.add('a', 'plate', { design: { x: 0.2, y: 0.2, z: 0.01 }, world: pose(0, 0, 0.005) }); m.add('b', 'plate', { on: ['a', 'top'], design: { x: 0.05, y: 0.05, z: 0.01 } });
    const d = reshape(m.doc, 'b', (p) => ({ ...p, design: { ...p.design, z: 0.03 } }));
    expect(at(m.doc, 'b').pos[2]).toBeCloseTo(0.015, 9); expect(at(d, 'b').pos[2]).toBeCloseTo(0.025, 9);
  });
  test('複製會帶子零件；刪除會帶走子零件、線與連接', () => {
    const d = carDoc(), c = duplicate(d, ['motorL']).doc;
    expect(c.parts.length).toBe(d.parts.length + 2);
    const r = removeParts(d, ['motorL']);
    expect(r.parts.length).toBe(d.parts.length - 2); expect(r.wires.flat().some((t) => t.startsWith('motorL.'))).toBe(false);
  });
  test('存成自己的零件再放回來，內部接線與重量相同', () => {
    const d = carDoc(), root = d.parts.find((p) => !p.parent)!.id, c = extract(d, [root]), n = insert({ ...d, parts: [], wires: [], links: [], pose: {} }, c, null, at(d, root)).doc, mass = (x: Doc) => { const R = resolveAll(x); return massOf(x, R, placeAll(x, R), R.keys()).mass; };
    expect(n.wires.length).toBe(d.wires.length); expect(mass(n)).toBeCloseTo(mass(d), 12);
    expect(analyze(n, resolveAll(n)).issues).toEqual([]);
  });
});
describe('存檔', () => {
  test.each(EXAMPLES.map((e) => [e.id, e] as const))('%s 匯出再匯入完全相同', (_i, e) => { const d = sanitizeDoc(e.make()); expect(toJson(fromJson(toJson(d)))).toBe(toJson(d)); });
  test('STL 三角形也保留', () => {
    const tris = new Float32Array([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0]), d = { ...carDoc(), meshes: { m: { name: 'a', tris } } };
    expect([...fromJson(toJson(d)).meshes.m.tris]).toEqual([...tris]);
  });
  test('壞資料丟掉，不讓整份失效', () => {
    const d = carDoc(), n = sanitizeDoc({ ...d, parts: [...d.parts, { id: 'zz', type: 'nope' }, { id: 'p', type: 'plate', parent: { part: 'q', frame: 'top' } }, { id: 'q', type: 'plate', parent: { part: 'p', frame: 'top' } }], wires: [...d.wires, ['x.y', 'battery.+'], 3] } as never);
    expect(n.parts.length).toBe(d.parts.length); expect(n.wires.length).toBe(d.wires.length);
  });
  test('別的檔案會說明原因', () => expect(() => fromJson('{"a":1}')).toThrow(/不是 RobotBench/));
});
describe('舊版存檔轉入', () => {
  test('沒有舊檔就沒有東西', () => expect(migrateV1(null, null)).toBeNull());
  test('零件、層板間距、擺放、接線與程式都保留', () => {
    const d = migrateV1(JSON.stringify({ build: { deck: 0.06, place: { battery: { level: 2, x: 0.01, y: 0, turn: 0 } } }, installed: ['plate0', 'plate1', 'plate2', 'posts0', 'posts1', 'battery', 'controller'], wires: [['battery.+', 'battery.-']] }), 'print(1)')!;
    expect(d.program).toBe('print(1)'); expect(d.wires).toEqual([['battery.+', 'battery.-']]);
    expect(d.parts.some((p) => p.type === 'motor25')).toBe(false);
    const P = placeAll(d, resolveAll(d)); expect(P.get('battery')!.body.pos[0]).toBeCloseTo(0.01, 9);
    expect(P.get('plate1')!.body.pos[2] - P.get('plate0')!.body.pos[2]).toBeGreaterThan(0.059);
  });
  test('只改過程式的人得到完整的車', () => expect(migrateV1(null, 'x=1')!.parts.length).toBe(carDoc().parts.length));
  test('壞掉的存檔仍救回程式', () => expect(migrateV1('{{', 'x=1')!.program).toBe('x=1'));
});
describe('數值來源與成本', () => {
  test('每種零件的每個數值都有來源、日期、等級', () => {
    for (const [id, t] of Object.entries(TYPES)) {
      const m = new Maker('x'); m.add('a', id);
      for (const r of paramRows(resolveAll(m.doc))) { expect([id, r.key, !!r.param.source, /^\d{4}-\d\d-\d\d$/.test(r.param.date), /^[ABCD]$/.test(r.param.grade)]).toEqual([id, r.key, true, true, true]); }
      if (t.price) expect([id, !!t.price.source && !!t.price.date]).toEqual([id, true]);
    }
  });
  test('沒有任何數值自稱實測', () => { for (const e of EXAMPLES) expect(toMeasure(paramRows(resolveAll(e.make()))).length).toBeGreaterThan(0); });
  test('數量折扣以採購數量計算，缺報價要列出', () => {
    const rows = bomRows(carDoc(), resolveAll(carDoc())), one = costPerRobot(rows, 1), many = costPerRobot(rows, 1000);
    expect(many.totals.USD).toBeLessThan(one.totals.USD); expect(one.missing.length).toBeGreaterThan(0);
  });
});
test('選好 STL 後底面仍貼在原本的面上', () => {
  // 60×40×20 mm 的長方體，原點在角上
  const v = [[0, 0, 0], [60, 0, 0], [60, 40, 0], [0, 40, 0], [0, 0, 20], [60, 0, 20], [60, 40, 20], [0, 40, 20]], f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const m = new Maker('x'); m.add('s', 'stl', { world: pose(0, 0, 0.01) });
  const low = (d: Doc) => { const R = resolveAll(d); return boundsOf(d, R, placeAll(d, R), ['s']).min[2]; }, was = low(m.doc);
  const d = reshape({ ...m.doc, meshes: { k: { name: 'k', tris: new Float32Array(f.flatMap((t) => t.flatMap((i) => v[i]))) } } }, 's', (p) => ({ ...p, mesh: 'k' }));
  expect(low(d)).toBeCloseTo(was, 6); expect(resolveAll(d).get('s')!.mass).toBeCloseTo(0.048 * 1.24, 4);
});

describe('點兩個面貼合', () => {
  const two = () => { const m = new Maker('貼'); m.add('t', 'plate', { fixed: true, design: { x: 0.2, y: 0.2, z: 0.02 }, world: pose(0, 0, 0.5) }); m.add('b', 'plate', { design: { x: 0.04, y: 0.02, z: 0.01 }, world: pose(1, 1, 1) }); return m.doc; };
  test('側面貼到桌面上：面對面、點重合，之後裝在桌上', () => {
    const d = two(), r = mateFaces(d, { id: 'b', point: [1.02, 1, 1], normal: [1, 0, 0] }, { id: 't', point: [0.05, 0, 0.51], normal: [0, 0, 1] }, 'flush');
    if ('error' in r) throw new Error(r.error);
    const R = resolveAll(r.doc), P = placeAll(r.doc, R), bb = boundsOf(r.doc, R, P, ['b']);
    expect(bb.min[2]).toBeCloseTo(0.51, 9); expect(bb.max[2]).toBeCloseTo(0.55, 9);
    expect(partById(r.doc, 'b')!.parent?.part).toBe('t');
  });
  test('留間距、對齊同一平面', () => {
    const d = two(), g = mateFaces(d, { id: 'b', point: [1, 1, 0.995], normal: [0, 0, -1] }, { id: 't', point: [0, 0, 0.51], normal: [0, 0, 1] }, 'flush', 0.003);
    if ('error' in g) throw new Error(g.error);
    expect(boundsOf(g.doc, resolveAll(g.doc), placeAll(g.doc, resolveAll(g.doc)), ['b']).min[2]).toBeCloseTo(0.513, 9);
    const a = mateFaces(d, { id: 'b', point: [1, 1, 1.005], normal: [0, 0, 1] }, { id: 't', point: [0, 0, 0.51], normal: [0, 0, 1] }, 'align', 0, false);
    if ('error' in a) throw new Error(a.error);
    const bb = boundsOf(a.doc, resolveAll(a.doc), placeAll(a.doc, resolveAll(a.doc)), ['b']);
    expect(bb.max[2]).toBeCloseTo(0.51, 9); expect(bb.min[0]).toBeCloseTo(0.98, 9);
  });
  test('不能貼到裝在自己上面的零件', () => {
    const m = new Maker('x'); m.add('a', 'plate', { design: { x: 0.1, y: 0.1, z: 0.01 } }); m.add('c', 'plate', { on: ['a', 'top'], design: { x: 0.02, y: 0.02, z: 0.01 } });
    expect(mateFaces(m.doc, { id: 'a', point: [0, 0, 0], normal: [0, 0, 1] }, { id: 'c', point: [0, 0, 0.02], normal: [0, 0, 1] }, 'flush')).toHaveProperty('error');
  });
});
