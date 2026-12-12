/** 料件工坊的自訂零件跟著機器人檔案走：存檔帶著零件 JSON，讀檔時先登錄成型號 */
import { describe, expect, test } from 'vitest';
import { emptyDoc, fromJson, toJson, TYPES, BUILT_IN, type Doc } from '../src/core/doc.ts';
import { exportPart } from '../src/core/partSchema.ts';

describe('自訂零件存讀檔', () => {
  const ex = exportPart('sts3215', TYPES.sts3215);
  const j = { ...ex.json!, id: 'u_my_servo', name: '我的伺服' };
  test('匯出得到零件 JSON', () => { expect(ex.json).toBeTruthy(); });
  test('讀檔時登錄型號，用到它的零件保留', () => {
    delete TYPES.u_my_servo;
    const d: Doc = { ...emptyDoc(), parts: [{ id: 's1', type: 'u_my_servo', name: '我的伺服', parent: null, pos: [0, 0, 0.05], rot: [1, 0, 0, 0] }], partTypes: [j] };
    const back = fromJson(toJson(d));
    expect(back.parts.map((p) => p.type)).toEqual(['u_my_servo']);
    expect(TYPES.u_my_servo?.name).toBe('我的伺服');
    expect(back.partTypes?.map((x) => x.id)).toEqual(['u_my_servo']);
  });
  test('格式壞掉的自訂零件不登錄，用到它的零件被略過', () => {
    delete TYPES.u_bad;
    const d = { ...emptyDoc(), parts: [{ id: 'b1', type: 'u_bad', name: 'x', parent: null, pos: [0, 0, 0], rot: [1, 0, 0, 0] }], partTypes: [{ id: 'u_bad', name: 'x' }] };
    expect(fromJson(JSON.stringify(d)).parts).toEqual([]);
    expect(TYPES.u_bad).toBeUndefined();
  });
  test('不能用自訂零件蓋掉內建型號', () => {
    const before = TYPES.sts3215;
    fromJson(toJson({ ...emptyDoc(), partTypes: [{ ...j, id: 'sts3215' }] } as Doc));
    expect(TYPES.sts3215).toBe(before);
    expect(BUILT_IN.has('sts3215')).toBe(true);
  });
});
