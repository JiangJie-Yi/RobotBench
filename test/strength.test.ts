import { describe, expect, test } from 'vitest';
import { G } from '../src/core/compile.ts';
import { placeAll, resolveAll, type Doc } from '../src/core/doc.ts';
import { Maker, pose } from '../src/core/maker.ts';
import { axisAngle } from '../src/core/math.ts';
import { rectTorsion, sectionOf, solveBeam, strength, strengthReport, STRENGTH, type MatStrength, type Section, type StrengthItem } from '../src/core/strength.ts';
import { EXAMPLES } from '../src/examples/index.ts';

const kg = (value: number) => ({ mass: { value, grade: 'D' as const, source: '測試', date: '2026-12-11' } });
const mat = (k: string) => STRENGTH[k] as MatStrength;
const report = (d: Doc) => { const R = resolveAll(d), P = placeAll(d, R); return { R, list: strengthReport(d, R, P), checks: strength(d, R, P) }; };
const item = (list: StrengthItem[], id: string) => { const it = list.find((x) => x.id === id)!; if (!it.ok) throw new Error(`${id} 被略過：${it.why}`); return it; };
const near = (got: number, want: number, rel = 0.003) => expect(Math.abs(got / want - 1)).toBeLessThan(rel);
/** 鎖在世界上的牆，前面（+x）在 x = 0.01 */
const wall = (name: string) => { const m = new Maker(name); m.add('wall', 'plate', { fixed: true, design: { x: 0.02, y: 0.1, z: 0.1 }, world: pose(0, 0, 0.5) }); return m; };

describe('懸臂樑對照教科書公式', () => {
  // 矩形斷面鋼板 L = 200 mm、b = 20 mm、h = 5 mm，自重設成幾乎 0，尖端掛 1 kg（厚 2 mm 的小塊，重心再外伸 e = 1 mm）
  const L = 0.2, b = 0.02, h = 0.005, P = 1 * G, e = 0.001;
  const m = wall('懸臂');
  m.add('beam', 'plate', { material: 'steel', design: { x: L, y: b, z: h }, on: ['wall', 'front'], world: pose(0.01 + L / 2, 0, 0.5), over: kg(1e-12) });
  m.add('tip', 'plate', { design: { x: 0.01, y: 0.01, z: 2 * e }, on: ['beam', 'front'], over: kg(1) });
  const { list } = report(m.doc), it = item(list, 'beam'), E = mat('steel').E.value, I = (b * h ** 3) / 12;
  test('尖端集中載重：σ = M·c/I，M = P·(L + e)', () => {
    expect(it.kind).toBe('cantilever');
    near(it.result.span, L, 1e-6);
    near(it.result.sigma, (P * (L + e) * (h / 2)) / I);
    expect(it.result.tau).toBeLessThan(1e-3);
    // 最大應力在固定端
    expect(Math.abs(it.at[0] - 0.01)).toBeLessThan(1e-3);
  });
  test('尖端撓度：δ = PL³/3EI + (P·e)L²/2EI', () => near(it.result.sag, (P * L ** 3) / (3 * E * I) + (P * e * L ** 2) / (2 * E * I)));
  test('安全係數 = 降伏強度 / 應力；零件上覆寫降伏強度會照用', () => {
    near(it.sf, mat('steel').yield.value / it.result.vm, 1e-9);
    const d = structuredClone(m.doc), beam = d.parts.find((x) => x.id === 'beam')!;
    beam.over = { ...beam.over, yield: { value: 520e6, grade: 'B', source: '測試：304 不鏽鋼板', date: '2026-12-11' } };
    const o = item(report(d).list, 'beam');
    near(o.sf, 520e6 / it.result.vm, 1e-9); expect(o.params.yield.grade).toBe('B');
  });
  test('脆性材料用最大主應力比', () => {
    const d = structuredClone(m.doc); d.parts.find((x) => x.id === 'beam')!.material = 'acrylic';
    const o = item(report(d).list, 'beam');
    near(o.eq, o.result.sigma / 2 + Math.hypot(o.result.sigma / 2, o.result.tau), 1e-9); expect(o.brittle).toBe(true);
  });

  test('只有自重（均布載重）：M = wL²/2、δ = wL⁴/8EI', () => {
    const m2 = wall('自重');
    m2.add('beam', 'plate', { material: 'al', design: { x: 0.5, y: 0.01, z: 0.004 }, on: ['wall', 'front'], world: pose(0.26, 0, 0.5) });
    const { R, list: l2 } = report(m2.doc), t = item(l2, 'beam'), w = (R.get('beam')!.mass * G) / 0.5, I2 = (0.01 * 0.004 ** 3) / 12, E2 = mat('al').E.value;
    near(t.result.sigma, ((w * 0.5 ** 2) / 2) * 0.002 / I2);
    near(t.result.sag, (w * 0.5 ** 4) / (8 * E2 * I2));
  });

  test('空心圓管：I = π(r⁴ − rᵢ⁴)/4', () => {
    const r = 0.01, t = 0.001, H = 0.3, ri = r - t, m3 = wall('圓管');
    m3.add('tube', 'tube', { material: 'al', design: { r, t, h: H }, on: ['wall', 'front'], world: pose(0.01 + H / 2, 0, 0.5, axisAngle([0, 1, 0], Math.PI / 2)), over: kg(1e-12) });
    m3.add('tip', 'plate', { design: { x: 0.01, y: 0.01, z: 2 * e }, on: ['tube', 'top'], over: kg(2) });
    const { list: l3 } = report(m3.doc), it3 = item(l3, 'tube'), I3 = (Math.PI * (r ** 4 - ri ** 4)) / 4, E3 = mat('al').E.value, F = 2 * G;
    near(it3.result.sigma, (F * (H + e) * r) / I3);
    near(it3.result.sag, (F * H ** 3) / (3 * E3 * I3) + (F * e * H ** 2) / (2 * E3 * I3));
  });
});

describe('簡支樑對照教科書公式', () => {
  test('中央集中載重：M = PL/4、δ = PL³/48EI', () => {
    // 樑本身是最上層，兩支腳踩在地上；跨距 = 兩腳中心距 360 mm，兩端各外伸 20 mm
    const S = 0.36, b = 0.02, h = 0.004, P = 2 * G, m = new Maker('簡支');
    m.add('beam', 'plate', { material: 'al', design: { x: 0.4, y: b, z: h }, world: pose(0, 0, 0.1 + h / 2), over: kg(1e-12) });
    for (const [id, x] of [['legA', -S / 2], ['legB', S / 2]] as const) m.add(id, 'rod', { material: 'al', design: { r: 0.003, h: 0.1 }, on: ['beam', 'bottom'], world: pose(x, 0, 0.05) });
    m.add('load', 'plate', { design: { x: 0.0005, y: 0.01, z: 0.01 }, on: ['beam', 'top'], world: pose(0, 0, 0.1 + h + 0.005), over: kg(2) });
    const { list } = report(m.doc), it = item(list, 'beam'), I = (b * h ** 3) / 12, E = mat('al').E.value;
    expect(it.kind).toBe('simple');
    near(it.result.span, S, 1e-6);
    near(it.result.sigma, ((P * S) / 4) * (h / 2) / I);
    near(it.result.sag, (P * S ** 3) / (48 * E * I));
    // 腳和地面、另一支腳形成迴路，各撐多少屬超靜定，略過
    const leg = list.find((x) => x.id === 'legA')!;
    expect(leg.ok ? '' : leg.why).toContain('迴路');
  });
  test('立在地上的柱子：地面當固定端，頂端載重全部變成壓力', () => {
    const m = new Maker('柱'), r = 0.004, H = 0.15;
    m.add('post', 'rod', { material: 'al', design: { r, h: H }, world: pose(0, 0, H / 2), over: kg(1e-12) });
    m.add('top', 'plate', { design: { x: 0.02, y: 0.02, z: 0.002 }, on: ['post', 'top'], over: kg(3) });
    const it = item(report(m.doc).list, 'post'), I = (Math.PI * r ** 4) / 4;
    expect(it.kind).toBe('cantilever');
    near(it.result.compress, 3 * G, 1e-6);
    near(it.result.sigma, (3 * G) / (Math.PI * r * r));
    near(it.result.critical, (Math.PI ** 2 * mat('al').E.value * I) / (2 * H) ** 2, 1e-6);
  });
});

describe('樑本身（直接給載重）', () => {
  const rod = sectionOf('rod', { r: 0.005, h: 0.2 }) as Section, E = 200e9, I = (Math.PI * 0.005 ** 4) / 4;
  test('懸臂圓棒尖端偏心載重：σ = PLr/I、τ = Tr/J、von Mises', () => {
    // 樑座標 (u, s1, s2)：力往 −s2，作用點偏 s1 = 30 mm → 扭矩 P·0.03
    const P = 50, d = 0.03, res = solveBeam({ sec: rod, E, loads: [{ u0: 0.1, u1: 0.1, F: [0, 0, -P], C: [0, 0, 0], at: [0.1, d, 0] }], support: { kind: 'cantilever', u: [-0.1, -0.1], at: [-0.1, 0, 0] } });
    const sigma = (P * 0.2 * 0.005) / I, tau = (P * d * 0.005) / (2 * I);
    near(res.sigma, sigma); near(res.tau, tau); near(res.vm, Math.sqrt(sigma ** 2 + 3 * tau ** 2));
  });
  test('懸臂受壓挫屈：Pcr = π²EI / (2L)²', () => {
    const res = solveBeam({ sec: rod, E, loads: [{ u0: 0.1, u1: 0.1, F: [-100, 0, 0], C: [0, 0, 0], at: [0.1, 0, 0] }], support: { kind: 'cantilever', u: [-0.1, -0.1], at: [-0.1, 0, 0] } });
    near(res.compress, 100, 1e-9); near(res.critical, (Math.PI ** 2 * E * I) / (4 * 0.2 ** 2), 1e-9);
    near(res.sigma, 100 / (Math.PI * 0.005 ** 2));
  });
  test('實心正方形扭轉 τ = T / (0.208 a³)（Timoshenko 表）', () => near(rectTorsion(0.01, 0.01)(1), 1 / (0.208 * 0.01 ** 3), 0.002));
  test('L 形角材斷面：等邊角材形心距外緣 (b² + bt − t²) / (2(2b − t))', () => {
    const s = sectionOf('angle', { x: 0.03, z: 0.03, w: 0.2, t: 0.003 }) as Section, bb = 0.03, t = 0.003, want = (bb * bb + bb * t - t * t) / (2 * (2 * bb - t));
    near(-s.c[0], want, 1e-9); near(0.015 - s.c[1], want, 1e-9);
    // 等邊角材 Ixx = Iyy，對稱軸 45°，所以 I12 ≠ 0
    near(s.I11, s.I22, 1e-9); expect(Math.abs(s.I12)).toBeGreaterThan(0.1 * s.I11);
  });
});

describe('超過門檻會報、樑理論不適用就略過', () => {
  test('太重：安全係數 < 1 報錯，< 2 警告', () => {
    const make = (load: number, material = 'al') => { const m = wall('過載'); m.add('beam', 'plate', { material, design: { x: 0.1, y: 0.02, z: 0.006 }, on: ['wall', 'front'], world: pose(0.06, 0, 0.5) }); m.add('tip', 'plate', { design: { x: 0.01, y: 0.01, z: 0.002 }, on: ['beam', 'front'], over: kg(load) }); return report(m.doc).checks.filter((f) => f.parts.includes('beam') && !f.text.includes('下垂')); };
    // σ = PL·c/I ≈ P × 0.83 MPa/N；6061-T6 降伏 240 MPa → 10 kg 約 82 MPa（SF 2.9）、20 kg 約 164 MPa（SF 1.5）、40 kg 約 328 MPa
    expect(make(10)).toEqual([]);
    expect(make(20).map((f) => f.level)).toEqual(['warn']);
    expect(make(40)[0].text).toContain('永久變形');
    expect(make(40)[0].level).toBe('bad');
    // 壓克力是脆性：說「裂開」
    expect(make(10, 'acrylic')[0].text).toContain('裂開');
  });
  test('下垂超過跨距 2% 會警告', () => {
    const m = wall('下垂');
    m.add('beam', 'plate', { material: 'pla', design: { x: 0.4, y: 0.01, z: 0.002 }, on: ['wall', 'front'], world: pose(0.21, 0, 0.5) });
    const f = report(m.doc).checks.filter((x) => x.parts.includes('beam') && x.text.includes('下垂'));
    expect(f.length).toBe(1);
  });
  test('略過的情況都說明原因', () => {
    const m = wall('略過');
    m.add('wood', 'plate', { material: 'plywood', design: { x: 0.2, y: 0.02, z: 0.005 }, on: ['wall', 'front'], world: pose(0.11, 0, 0.5) });
    m.add('poly', 'poly', { on: ['wall', 'top'] });
    m.add('stub', 'plate', { material: 'al', design: { x: 0.02, y: 0.05, z: 0.005 }, on: ['wall', 'front'], world: pose(0.02, 0, 0.45) });
    m.add('gap', 'plate', { material: 'al', design: { x: 0.2, y: 0.02, z: 0.005 }, on: ['wall', 'front'], world: pose(0.2, 0, 0.3) });
    m.add('print', 'plate', { material: 'pla', design: { x: 0.2, y: 0.02, z: 0.005, fill: 0.2 }, on: ['wall', 'front'], world: pose(0.11, 0, 0.53) });
    const { list, checks } = report(m.doc), why = (id: string) => { const it = list.find((x) => x.id === id)!; return it.ok ? '' : it.why; };
    expect(why('wall')).toContain('鎖在世界上');
    expect(why('wood')).toContain('異向性');
    expect(why('poly')).toContain('斷面');
    expect(why('stub')).toContain('倍');
    expect(why('gap')).toContain('沒有碰到');
    expect(why('print')).toContain('填充率');
    expect(checks.every((f) => f.level === 'info')).toBe(true);
  });
  test('三處支撐是超靜定，略過', () => {
    const m = new Maker('三腳');
    m.add('beam', 'plate', { material: 'al', design: { x: 0.4, y: 0.02, z: 0.004 }, world: pose(0, 0, 0.102) });
    for (const [i, x] of [-0.18, 0, 0.18].entries()) m.add(`leg${i}`, 'rod', { material: 'al', design: { r: 0.003, h: 0.1 }, on: ['beam', 'bottom'], world: pose(x, 0, 0.05) });
    const it = report(m.doc).list.find((x) => x.id === 'beam')!;
    expect(it.ok ? '' : it.why).toContain('超靜定');
  });
});

describe.each(EXAMPLES.map((e) => [e.name, e] as const))('範例 %s', (_n, e) => {
  test('強度檢查沒有誤報', () => {
    const { list, checks } = report(e.make());
    expect(checks.filter((f) => f.level !== 'info')).toEqual([]);
    // 每顆結構件都有結果：算了或寫明略過原因
    for (const it of list) if (!it.ok) expect(it.why.length).toBeGreaterThan(5);
  });
});
