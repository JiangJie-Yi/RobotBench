/** 審查 R-005、R-006：刪除後 ID 重用繼承舊設定；鏡射不鏡射加工特徵 */
import { describe, expect, test } from 'vitest';
import { framePose, partById, placeAll, resolveAll, sanitizeDoc, type Doc } from '../../src/core/doc.ts';
import { addPart, mirror, removeParts } from '../../src/core/edit.ts';
import { addGroup, customGroups } from '../../src/core/groups.ts';
import { Maker, pose } from '../../src/core/maker.ts';
import { applyVars, withVars } from '../../src/core/vars.ts';

describe('R-005 刪掉零件後，同 ID 的新零件不能繼承舊的算式、對稱、群組', () => {
  test('新零件保持自己的尺寸與位置，不進舊群組', () => {
    const m = new Maker('t');
    m.add('base', 'plate', { world: pose(0, 0, 0.1), design: { x: 0.2, y: 0.2, z: 0.005 } });
    m.add('plate1', 'plate', { on: ['base', 'top'], local: pose(0, 0.05, 0), design: { x: 0.03, y: 0.03, z: 0.005 } });
    m.add('plate2', 'plate', { on: ['base', 'top'], local: pose(0, -0.05, 0), design: { x: 0.03, y: 0.03, z: 0.005 } });
    let d: Doc = sanitizeDoc(m.doc);
    d = withVars(d, { vars: [{ name: 'w', value: 40, unit: 'mm', note: '' }], exprs: { 'plate2.x': 'w' }, mirrors: [{ a: 'plate1', b: 'plate2', axis: 'y' }] } as never);
    d = addGroup(d, '右邊', ['plate2']);
    d = removeParts(applyVars(d).doc, ['plate2']);
    const added = addPart(d, 'plate', { part: 'base', frame: 'top' }, pose(0.07, 0.07, 0), { design: { x: 0.01, y: 0.01, z: 0.005 } });
    const after = applyVars(added.doc).doc, p = partById(after, added.id)!;
    expect(p.design?.x).toBeCloseTo(0.01, 6);
    expect(p.pos[1]).toBeGreaterThan(0); // 放在左邊 +y，不能被對稱搬到 −y
    expect(customGroups(after).some((g) => g.ids.includes(added.id))).toBe(false);
  });
});

describe('R-006 左右鏡射要連加工特徵一起鏡射', () => {
  test('孔的位置對 y=0 鏡射', () => {
    const m = new Maker('t');
    m.add('base', 'plate', { world: pose(0, 0, 0.1), design: { x: 0.3, y: 0.3, z: 0.005 } });
    m.add('mp', 'machined', { on: ['base', 'top'], local: pose(0, 0.08, 0), poly: [[-0.03, -0.02], [0.03, -0.02], [0.03, 0.02], [-0.03, 0.02]], features: [{ kind: 'hole', at: [0.015, 0.01], d: 0.004, through: true }] } as never);
    const d = sanitizeDoc(m.doc), R = resolveAll(d), P = placeAll(d, R);
    const w0 = framePose(R.get('mp')!, P.get('mp')!, 'hole0').pos;
    const out = mirror(d, ['mp']), nid = out.ids[0], R2 = resolveAll(out.doc), P2 = placeAll(out.doc, R2);
    const w1 = framePose(R2.get(nid)!, P2.get(nid)!, 'hole0').pos;
    expect(w1[0]).toBeCloseTo(w0[0], 4);
    expect(w1[1]).toBeCloseTo(-w0[1], 4);
  });
});
