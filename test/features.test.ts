import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { resolveAll, TYPES } from '../src/core/doc.ts';
import { compile } from '../src/core/compile.ts';
import { Maker } from '../src/core/maker.ts';
import { convexPieces, holeSegs, insideSolid, machine, machinedKey, machinedProps, machinedShapes, machinedTris, pointInPoly, type Feature } from '../src/core/features.ts';
import { FEATURED, type FeaturedContext } from '../src/core/parts/featured.ts';
import { area, isClosed, shapesProps, unitProps, volume, type Poly } from '../src/core/shapes.ts';
import type { MassProps, Sym } from '../src/core/math.ts';

const MM = 0.001;
const rect = (a: number, b: number, cx = 0, cy = 0): Poly => [[cx - a / 2, cy - b / 2], [cx + a / 2, cy - b / 2], [cx + a / 2, cy + b / 2], [cx - a / 2, cy + b / 2]];
const A = 100 * MM, B = 60 * MM, H = 3 * MM, PLATE = rect(A, B);

/**
 * 手算：板 = 一組平面圖形（正負號）在 z0..z1 之間擠出。
 * 每個圖形給面積、形心、對自己形心的 ∫x²、∫y²、∫xy。
 */
interface Lamina { s: 1 | -1; A: number; c: [number, number]; xx: number; yy: number; xy?: number; z0: number; z1: number }
function hand(ls: Lamina[]): MassProps {
  const m = ls.map((l) => l.s * l.A * (l.z1 - l.z0)), M = m.reduce((a, b) => a + b, 0);
  const zc = ls.map((l) => (l.z0 + l.z1) / 2);
  const com = [0, 1, 2].map((k) => ls.reduce((s, l, i) => s + m[i] * (k < 2 ? l.c[k] : zc[i]), 0) / M);
  const I: Sym = [0, 0, 0, 0, 0, 0];
  ls.forEach((l, i) => {
    const t = l.z1 - l.z0, dx = l.c[0] - com[0], dy = l.c[1] - com[1], dz = zc[i] - com[2], k = l.s * t;
    const X = k * l.xx + m[i] * dx * dx, Y = k * l.yy + m[i] * dy * dy, Z = (m[i] * t * t) / 12 + m[i] * dz * dz;
    I[0] += Y + Z; I[1] += X + Z; I[2] += X + Y;
    I[3] -= k * (l.xy ?? 0) + m[i] * dx * dy; I[4] -= m[i] * dx * dz; I[5] -= m[i] * dy * dz;
  });
  return { mass: M, com: com as unknown as MassProps['com'], inertia: I };
}
const box2 = (a: number, b: number, c: [number, number] = [0, 0], s: 1 | -1 = 1, z0 = -H / 2, z1 = H / 2): Lamina => ({ s, A: a * b, c, xx: (b * a ** 3) / 12, yy: (a * b ** 3) / 12, z0, z1 });
const disk = (r: number, c: [number, number], s: 1 | -1 = -1, z0 = -H / 2, z1 = H / 2): Lamina => ({ s, A: Math.PI * r * r, c, xx: (Math.PI * r ** 4) / 4, yy: (Math.PI * r ** 4) / 4, z0, z1 });
/** 長槽（沿 x），兩端半圓 */
function stadium(len: number, w: number, c: [number, number], s: 1 | -1 = -1): Lamina {
  const r = w / 2;
  return { s, A: len * w + Math.PI * r * r, c, yy: (len * w ** 3) / 12 + (Math.PI * r ** 4) / 4, xx: (w * len ** 3) / 12 + 2 * ((Math.PI * r ** 4) / 8 + len * (2 * r ** 3) / 3 + (len * len / 4) * (Math.PI * r * r) / 2), z0: -H / 2, z1: H / 2 };
}
/** 比較：體積相對誤差 vol、重心絕對誤差 com（m）、慣量相對（以最大主項為準） */
function near(got: MassProps, want: MassProps, vol = 1e-9, com = 1e-9, ine = 1e-9) {
  expect(Math.abs(got.mass - want.mass) / want.mass).toBeLessThan(vol);
  for (let k = 0; k < 3; k++) expect(Math.abs(got.com[k] - want.com[k])).toBeLessThan(com);
  const big = Math.max(...want.inertia.slice(0, 3));
  for (let k = 0; k < 6; k++) expect([k, Math.abs(got.inertia[k] - want.inertia[k]) / big < ine]).toEqual([k, true]);
}
/** 慣量對孔的近似（等面積多邊形）只差在萬分之幾 */
const POLY_I = 5e-4;

describe('開孔板的體積、重心、慣量符合手算', () => {
  test('沒有特徵就是實心板', () => {
    const m = machine(PLATE, H, []);
    expect(m.pieces.length).toBe(1);
    near(machinedProps(m), hand([box2(A, B)]));
  });
  test('正中間一個圓孔', () => {
    const r = 10 * MM, m = machine(PLATE, H, [{ kind: 'hole', at: [0, 0], d: 2 * r, through: true }]);
    expect(m.problems).toEqual([]);
    near(machinedProps(m), hand([box2(A, B), disk(r, [0, 0])]), 1e-9, 1e-12, POLY_I);
  });
  test('偏心孔：重心往反方向移、出現慣性積', () => {
    const r = 8 * MM, c: [number, number] = [30 * MM, 12 * MM], m = machine(PLATE, H, [{ kind: 'hole', at: c, d: 2 * r, through: true }]);
    const got = machinedProps(m), want = hand([box2(A, B), disk(r, c)]);
    near(got, want, 1e-9, 1e-9, POLY_I);
    // 手算重心：−(孔面積 × 孔位置) ÷ 剩下面積
    const ah = Math.PI * r * r, rest = A * B - ah;
    expect(got.com[0]).toBeCloseTo((-ah * c[0]) / rest, 12);
    expect(got.com[1]).toBeCloseTo((-ah * c[1]) / rest, 12);
    expect(got.inertia[3]).not.toBe(0);
  });
  test('長槽（水平、斜 30°）', () => {
    const len = 30 * MM, w = 8 * MM, c: [number, number] = [-20 * MM, 5 * MM];
    const m = machine(PLATE, H, [{ kind: 'slot', at: c, len, w, through: true }]);
    near(machinedProps(m), hand([box2(A, B), stadium(len, w, c)]), 1e-9, 1e-9, POLY_I);
    // 斜的：體積一樣，重心照樣只看形心
    const t = machine(PLATE, H, [{ kind: 'slot', at: c, len, w, angle: Math.PI / 6, through: true }]), g = machinedProps(t);
    expect(Math.abs(g.mass - machinedProps(m).mass) / g.mass).toBeLessThan(1e-9);
    expect(g.inertia[3]).not.toBeCloseTo(0, 14);
  });
  test('盲孔與凹槽：重心往沒挖的那一面移', () => {
    const r = 6 * MM, dep = 1 * MM, c: [number, number] = [-25 * MM, -10 * MM];
    const m = machine(PLATE, H, [{ kind: 'hole', at: c, d: 2 * r, depth: dep }, { kind: 'pocket', poly: rect(20 * MM, 16 * MM, 20 * MM, 0), depth: 2 * MM, side: 'bottom' }]);
    expect(m.problems).toEqual([]);
    const want = hand([box2(A, B), disk(r, c, -1, H / 2 - dep, H / 2), box2(20 * MM, 16 * MM, [20 * MM, 0], -1, -H / 2, -H / 2 + 2 * MM)]);
    near(machinedProps(m), want, 1e-9, 1e-9, POLY_I);
  });
  test('沉頭座（大盲孔包住小穿孔）', () => {
    const m = machine(PLATE, H, [{ kind: 'hole', at: [0, 0], d: 3.4 * MM, through: true }, { kind: 'hole', at: [0, 0], d: 6 * MM, depth: 1.5 * MM }]);
    expect(m.problems).toEqual([]);
    const want = hand([box2(A, B), disk(1.7 * MM, [0, 0]), disk(3 * MM, [0, 0], -1, H / 2 - 1.5 * MM, H / 2), disk(1.7 * MM, [0, 0], 1, H / 2 - 1.5 * MM, H / 2)]);
    near(machinedProps(m), want, 1e-9, 1e-9, POLY_I);
  });
  test('挖穿的窗口（深度 ≥ 板厚）和四角安裝孔', () => {
    const fs: Feature[] = [{ kind: 'pocket', poly: rect(40 * MM, 20 * MM), depth: 10 * MM }, ...[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]): Feature => ({ kind: 'hole', at: [i * 42 * MM, j * 22 * MM], d: 3.2 * MM, through: true }))];
    const m = machine(PLATE, H, fs);
    expect(m.problems).toEqual([]);
    const want = hand([box2(A, B), box2(40 * MM, 20 * MM, [0, 0], -1), ...[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => disk(1.6 * MM, [i * 42 * MM, j * 22 * MM]))]);
    near(machinedProps(m), want, 1e-9, 1e-9, POLY_I);
  });
});

describe('角落與邊緣', () => {
  test('四角圓角：面積 = ab − (4 − π)r²（折線解成等面積，所以精確）', () => {
    const r = 10 * MM, fs: Feature[] = [0, 1, 2, 3].map((i) => ({ kind: 'fillet', edge: i, r }));
    const m = machine(PLATE, H, fs);
    expect(m.problems).toEqual([]);
    expect(area(m.outline)).toBeCloseTo(A * B - (4 - Math.PI) * r * r, 15);
    expect(machinedProps(m).mass).toBeCloseTo(area(m.outline) * H, 15);
    // 折線仍貼著圓弧：每一點離圓心的距離和 r 差不到 2%
    const c = [A / 2 - r, B / 2 - r];
    for (const q of m.outline) if (q[0] > c[0] && q[1] > c[1]) expect(Math.abs(Math.hypot(q[0] - c[0], q[1] - c[1]) - r) / r).toBeLessThan(0.02);
  });
  test('角落倒角、順時針輸入的輪廓也用同一個頂點編號', () => {
    const r = 5 * MM, cw = [...PLATE].reverse();
    const m = machine(cw, H, [{ kind: 'chamfer', edge: 0, r }]);
    expect(m.problems).toEqual([]);
    expect(area(m.outline)).toBeCloseTo(A * B - (r * r) / 2, 15);
    // 頂點 0 在順時針輸入裡是 (−a/2, b/2)：那個角被切掉
    expect(pointInPoly([-A / 2 + 0.5 * MM, B / 2 - 0.5 * MM], m.outline)).toBe(false);
    expect(pointInPoly([A / 2 - 0.5 * MM, B / 2 - 0.5 * MM], m.outline)).toBe(true);
  });
  test('上緣 45° 倒角：階梯近似，誤差在中點法的上限內', () => {
    const r = 1 * MM;
    for (const steps of [1, 3, 6]) {
      const m = machine(PLATE, H, [{ kind: 'chamfer', edge: 'top', r }], { steps });
      expect(m.problems).toEqual([]);
      // 真的倒角：距離上面 u 處，外框縮 r − u
      const exact = A * B * H - (A + B) * r * r + (4 * r ** 3) / 3;
      const err = Math.abs(machinedProps(m).mass - exact);
      expect(err).toBeLessThanOrEqual(r ** 3 / (3 * steps * steps) + 1e-15);
    }
  });
  test('上下緣圓角與孔口沉頭都做得出來，體積落在合理範圍', () => {
    const r = 1 * MM, base = A * B * H - Math.PI * (1.7 * MM) ** 2 * H;
    const m = machine(PLATE, H, [{ kind: 'hole', at: [0, 0], d: 3.4 * MM, through: true }, { kind: 'fillet', edge: 'top', r }, { kind: 'fillet', edge: 'bottom', r }, { kind: 'chamfer', edge: { feature: 0, side: 'top' }, r: 1.5 * MM }]);
    expect(m.problems).toEqual([]);
    const v = machinedProps(m).mass, fillet = 2 * 2 * (A + B) * (1 - Math.PI / 4) * r * r;
    expect(v).toBeLessThan(base - fillet * 0.8);
    expect(v).toBeGreaterThan(base - fillet * 1.2 - Math.PI * (3.2 * MM) ** 2 * 1.5 * MM);
    expect(insideSolid(m, [0, 0, H / 2 - 0.1 * MM])).toBe(false);
  });
  test('L 形輪廓（凹角）加內圓角與孔', () => {
    const L: Poly = [[0, 0], [80 * MM, 0], [80 * MM, 30 * MM], [30 * MM, 30 * MM], [30 * MM, 70 * MM], [0, 70 * MM]];
    const r = 5 * MM, m = machine(L, H, [{ kind: 'fillet', edge: 3, r }, { kind: 'hole', at: [15 * MM, 50 * MM], d: 6 * MM, through: true }, { kind: 'hole', at: [60 * MM, 15 * MM], d: 6 * MM, through: true }]);
    expect(m.problems).toEqual([]);
    // 內圓角補上 (1 − π/4) r²
    const plan = 80 * 30 * MM * MM + 30 * 40 * MM * MM + (1 - Math.PI / 4) * r * r - 2 * Math.PI * (3 * MM) ** 2;
    expect(machinedProps(m).mass).toBeCloseTo(plan * H, 14);
  });
});

describe('碰撞形狀', () => {
  const fs: Feature[] = [
    { kind: 'hole', at: [30 * MM, 12 * MM], d: 16 * MM, through: true },
    { kind: 'slot', at: [-20 * MM, 5 * MM], len: 30 * MM, w: 8 * MM, angle: 0.4, through: true },
    { kind: 'hole', at: [-35 * MM, -20 * MM], d: 10 * MM, depth: 1 * MM },
    { kind: 'pocket', poly: rect(20 * MM, 10 * MM, 20 * MM, -18 * MM), depth: 2 * MM, side: 'bottom' },
  ];
  const m = machine(PLATE, H, fs);
  test('每塊都是凸的、彼此不重疊、加起來就是整片', () => {
    expect(m.problems).toEqual([]);
    for (const p of m.pieces) p.poly.forEach((a, i) => { const b = p.poly[(i + 1) % p.poly.length], c = p.poly[(i + 2) % p.poly.length]; expect((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])).toBeGreaterThanOrEqual(-1e-15); });
    // 隨機點：在材料裡的點剛好落在一塊裡（邊界上的機率是 0）
    let s = 1;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    for (let n = 0; n < 3000; n++) {
      const q: [number, number, number] = [(rnd() - 0.5) * A, (rnd() - 0.5) * B, (rnd() - 0.5) * H];
      const hits = m.pieces.filter((p) => q[2] >= p.z0 && q[2] <= p.z1 && pointInPoly([q[0], q[1]], p.poly)).length;
      expect(hits).toBeLessThanOrEqual(1);
    }
  });
  test('孔、槽、凹槽的中心不在任何碰撞形狀裡；旁邊的材料在', () => {
    const zs = [-H / 2 + 1e-6, -0.6 * MM, 0, 0.6 * MM, H / 2 - 1e-6];
    for (const z of zs) {
      expect(insideSolid(m, [30 * MM, 12 * MM, z])).toBe(false);
      expect(insideSolid(m, [-20 * MM, 5 * MM, z])).toBe(false);
      // 槽兩端的圓心
      for (const k of [-1, 1]) expect(insideSolid(m, [-20 * MM + k * 15 * MM * Math.cos(0.4), 5 * MM + k * 15 * MM * Math.sin(0.4), z])).toBe(false);
      // 孔裡貼近孔壁（0.98 r）也是空的
      for (let a = 0; a < 2 * Math.PI; a += 0.1) expect(insideSolid(m, [30 * MM + 0.98 * 8 * MM * Math.cos(a), 12 * MM + 0.98 * 8 * MM * Math.sin(a), z])).toBe(false);
      expect(insideSolid(m, [30 * MM, 12 * MM + 9 * MM, z])).toBe(true);
    }
    // 盲孔：上面 1 mm 是空的，下面是實的
    expect(insideSolid(m, [-35 * MM, -20 * MM, H / 2 - 0.5 * MM])).toBe(false);
    expect(insideSolid(m, [-35 * MM, -20 * MM, 0])).toBe(true);
    // 底面凹槽
    expect(insideSolid(m, [20 * MM, -18 * MM, -H / 2 + 1 * MM])).toBe(false);
    expect(insideSolid(m, [20 * MM, -18 * MM, H / 2 - 0.5 * MM])).toBe(true);
  });
  test('碰撞塊數合理（不會一個孔切成幾十塊）', () => {
    // 每段孔壁至少要一塊（凸塊不能跨過孔的凹角），所以下限就是分段數
    expect(machine(PLATE, H, [{ kind: 'hole', at: [0, 0], d: 20 * MM, through: true }]).pieces.length).toBe(16);
    // 小孔自動用較少段：M3 孔 8 段
    expect(holeSegs(3.2 * MM, 16)).toBe(8);
    expect(machine(PLATE, H, [{ kind: 'hole', at: [0, 0], d: 3.2 * MM, through: true }]).pieces.length).toBe(8);
    expect(m.pieces.length).toBeLessThanOrEqual(80);
  });
  test('凸分解本身：方框扣兩個方孔，面積守恆', () => {
    const ps = convexPieces(rect(1, 1), [rect(0.2, 0.2, -0.2, 0), rect(0.2, 0.2, 0.2, 0.1)]);
    expect(ps.reduce((s, p) => s + area(p), 0)).toBeCloseTo(1 - 0.08, 12);
  });
});

describe('不能做的特徵會被擋下並說明原因', () => {
  test('孔超出板邊、孔交疊、尺寸錯', () => {
    const m = machine(PLATE, H, [
      { kind: 'hole', at: [0, 0], d: 10 * MM, through: true },
      { kind: 'hole', at: [4 * MM, 0], d: 10 * MM, through: true },
      { kind: 'hole', at: [A / 2, 0], d: 10 * MM, through: true },
      { kind: 'hole', at: [20 * MM, 0], d: -1, through: true },
      { kind: 'fillet', edge: 9, r: 1 * MM },
      { kind: 'fillet', edge: 0, r: 70 * MM },
    ]);
    expect(m.used).toEqual([0]);
    expect(m.problems.map((p) => p.feature)).toEqual([1, 2, 3, 4, 5]);
    expect(m.problems[0].message).toContain('交疊');
    expect(m.problems[1].message).toContain('板邊');
    // 被擋下的不影響重量
    near(machinedProps(m), hand([box2(A, B), disk(5 * MM, [0, 0])]), 1e-9, 1e-12, POLY_I);
  });
});

describe('零件型號「加工板」', () => {
  const t = FEATURED.machined;
  const ctx = (features: Feature[], extra: Partial<FeaturedContext> = {}): FeaturedContext => ({ d: { h: H, seg: 16, steps: 3, fill: 1 }, s: {}, poly: PLATE, mesh: null, meshes: {}, look: 'alu', features, ...extra });
  const fs: Feature[] = [{ kind: 'hole', at: [30 * MM, 12 * MM], d: 16 * MM, through: true }, { kind: 'slot', at: [-20 * MM, 5 * MM], len: 30 * MM, w: 8 * MM, through: true }];
  test('形狀的體積、重量分布和 machinedProps 一樣；沒有特徵時同自由外形板', () => {
    const b = t.build(ctx(fs)), m = machine(PLATE, H, fs), want = machinedProps(m);
    expect(volume(b.shapes)).toBeCloseTo(want.mass, 15);
    const sp = shapesProps(b.shapes, want.mass);
    for (let k = 0; k < 3; k++) expect(sp.com[k]).toBeCloseTo(want.com[k], 12);
    for (let k = 0; k < 6; k++) expect(sp.inertia[k]).toBeCloseTo(want.inertia[k], 14);
    const plain: FeaturedContext = { ...ctx([]), features: undefined };
    expect(volume(t.build(plain).shapes)).toBeCloseTo(A * B * H, 15);
    expect(b.frames.hole0.pos).toEqual([30 * MM, 12 * MM, H / 2]);
    expect(b.mate.pos[2]).toBe(-H / 2);
  });
  test('顯示網格：封閉、體積與重心一致；放進 meshes 後改畫網格、重量不變', () => {
    const m = machine(PLATE, H, fs), tris = machinedTris(m), key = machinedKey(PLATE, H, fs, { seg: 16, steps: 3 });
    expect(isClosed(tris)).toBe(true);
    const u = unitProps({ kind: 'mesh', mesh: key, scale: 1 }, { [key]: { name: '加工板', tris } }), want = machinedProps(m);
    expect(u.mass).toBeCloseTo(want.mass, 12);
    for (let k = 0; k < 3; k++) expect(u.com[k]).toBeCloseTo(want.com[k], 9);
    const b = t.build(ctx(fs, { meshes: { [key]: { name: '加工板', tris } } }));
    expect(b.shapes.filter((s) => s.kind === 'mesh' && s.visible && !s.solid).length).toBe(1);
    expect(b.shapes.filter((s) => s.kind === 'prism').every((s) => !s.visible && s.solid)).toBe(true);
    expect(volume(b.shapes, { [key]: { name: '加工板', tris } })).toBeCloseTo(want.mass, 15);
  });
  test('碰撞形狀全部是凸的 prism，孔中心不在裡面', () => {
    const shapes = machinedShapes(machine(PLATE, H, fs), 'alu');
    expect(shapes.every((s) => s.kind === 'prism' && s.solid)).toBe(true);
    for (const s of shapes) if (s.kind === 'prism') expect(pointInPoly([30 * MM, 12 * MM], s.poly)).toBe(false);
  });
});

describe('接上現有流程（測試裡暫時登記型號，不改 doc.ts）', () => {
  const fs: Feature[] = [
    { kind: 'hole', at: [30 * MM, 12 * MM], d: 16 * MM, through: true },
    { kind: 'slot', at: [-20 * MM, 5 * MM], len: 30 * MM, w: 8 * MM, through: true },
    ...[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]): Feature => ({ kind: 'hole', at: [i * 42 * MM, j * 22 * MM], d: 3.2 * MM, through: true })),
  ];
  const ID_ = '__machinedTest';
  beforeAll(() => { TYPES[ID_] = { ...FEATURED.machined, build: (c) => FEATURED.machined.build({ ...c, features: fs } as FeaturedContext) }; });
  afterAll(() => { delete TYPES[ID_]; });
  test('resolve 的重量 = 鋁密度 × 扣孔後體積；compile 每塊一個凸網格', () => {
    const mk = new Maker('x');
    mk.add('a', ID_, { poly: PLATE, design: { h: H } });
    const R = resolveAll(mk.doc), r = R.get('a')!, m = machine(PLATE, H, fs);
    expect(r.mass).toBeCloseTo(2700 * machinedProps(m).mass, 12);
    const xml = compile(mk.doc, R).xml;
    expect((xml.match(/type="mesh"/g) ?? []).length).toBe(m.pieces.length);
  });
  test('二十個孔的板，算一次不到三秒', () => {
    const many: Feature[] = Array.from({ length: 20 }, (_, i) => ({ kind: 'hole', at: [(-40 + (i % 5) * 20) * MM, (-18 + Math.floor(i / 5) * 12) * MM], d: 6 * MM, through: true }));
    const t0 = performance.now(), m = machine(rect(120 * MM, 60 * MM), H, many, { seg: 15.9 });
    expect(m.problems).toEqual([]);
    expect(performance.now() - t0).toBeLessThan(3000); // 共用電腦負載高時量過 1.5 秒；門檻放寬只防明顯變慢
    expect(machinedProps(m).mass).toBeCloseTo((120 * 60 * MM * MM - 20 * Math.PI * (3 * MM) ** 2) * H, 14);
  });
});
