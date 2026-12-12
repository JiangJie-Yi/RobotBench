import { describe, expect, it } from 'vitest';
import { magnet, overlapOf, type Box } from '../src/core/magnet.ts';
import { addPart, mountOn } from '../src/core/edit.ts';
import { emptyDoc, partById, placeAll, resolveAll } from '../src/core/doc.ts';
import type { Vec3 } from '../src/core/math.ts';

const box = (min: number[], max: number[]): Box => ({ min: min as unknown as Vec3, max: max as unknown as Vec3 });
const plate = { id: 'plate', box: box([-0.1, -0.1, 0], [0.1, 0.1, 0.003]) };
const cube = box([0, 0, 0.01], [0.02, 0.02, 0.03]);
const near = (a: readonly number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 9));

describe('拖曳磁吸', () => {
  it('差幾 mm 就坐到板子上面', () => {
    const s = magnet(cube, [0.0013, 0.0021, -0.004], [plate], 0.006);
    expect(s.target).toBe('plate');
    expect(s.face).toEqual({ axis: 2, side: 1 });
    near(s.t, [0.0013, 0.0021, -0.007]);
    expect(s.overlap).toBeNull();
  });
  it('插進去一點會被推出來', () => {
    const s = magnet(cube, [0, 0, -0.0085], [plate], 0.006);
    expect(s.t[2]).toBeCloseTo(-0.007, 9);
  });
  it('離太遠就不吸（脫開）', () => {
    const s = magnet(cube, [0, 0, 0.02], [plate], 0.006);
    expect(s.target).toBeNull();
    near(s.t, [0, 0, 0.02]);
  });
  it('貼上後邊與中心對齊（中心優先）', () => {
    const post = { id: 'post', box: box([0.05, 0.05, 0.03], [0.07, 0.07, 0.1]) };
    // 方塊在柱子下面 2 mm、偏 3 mm：吸上去、中心對齊
    const s = magnet(box([0, 0, 0], [0.02, 0.02, 0.028]), [0.053, 0.047, 0], [post], 0.006);
    expect(s.face).toEqual({ axis: 2, side: -1 });
    near(s.t, [0.05, 0.05, 0.002]);
    expect(s.align).toEqual(['center', 'center', null]);
  });
  it('側面貼合', () => {
    const wall = { id: 'wall', box: box([0.1, -0.1, 0], [0.11, 0.1, 0.2]) };
    const s = magnet(cube, [0.077, 0, 0], [wall], 0.006);
    expect(s.target).toBe('wall');
    expect(s.face).toEqual({ axis: 0, side: -1 });
    expect(s.t[0]).toBeCloseTo(0.08, 9);
  });
  it('吸完若插進別顆，回報重疊', () => {
    const other = { id: 'other', box: box([0.015, 0, -0.01], [0.03, 0.02, 0.02]) };
    const s = magnet(cube, [0, 0, -0.008], [plate, other], 0.006);
    expect(s.target).toBe('plate');
    expect(s.overlap).toBe('other');
    expect(overlapOf(cube, [plate])).toBeNull();
  });
  it('放開後裝到目標上，世界位置不變', () => {
    let d = addPart(emptyDoc(), 'plate', null, { pos: [0, 0, 0.1], rot: [1, 0, 0, 0] }, { id: 'base' }).doc;
    d = addPart(d, 'plate', null, { pos: [0, 0, 0.2], rot: [1, 0, 0, 0] }, { id: 'top' }).doc;
    const before = placeAll(d, resolveAll(d)).get('top')!.body;
    const m = mountOn(d, ['top'], 'base', [0, 0, 0.1]);
    expect(partById(m, 'top')!.parent?.part).toBe('base');
    const after = placeAll(m, resolveAll(m)).get('top')!.body;
    near(after.pos, [...before.pos]);
    // 不能裝到自己底下的零件
    expect(mountOn(m, ['base'], 'top', [0, 0, 0])).toBe(m);
  });
});

describe('允許重疊的不報', () => {
  it('may 的零件仍可吸，但不算重疊', () => {
    const mount = { id: 'mount', box: box([0.015, 0, -0.01], [0.03, 0.02, 0.02]), may: true };
    const s = magnet(cube, [0, 0, -0.008], [plate, mount], 0.006);
    expect(s.overlap).toBeNull();
  });
});

describe('選吸附對象', () => {
  it('板子上冒出一點的柱頭，仍吸在面積大的板子上', () => {
    const post = { id: 'post', box: box([0.015, 0.015, -0.05], [0.025, 0.025, 0.004]) };
    const s = magnet(cube, [0, 0, -0.0075], [post, plate], 0.006);
    expect(s.target).toBe('plate');
    expect(s.overlap).toBe('post');
  });
});
