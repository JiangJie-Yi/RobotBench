import { describe, expect, test } from 'vitest';
import loadMujoco from '@mujoco/mujoco';
import { interference } from '../src/core/checks.ts';
import { compile, G } from '../src/core/compile.ts';
import { resolveAll, type Doc } from '../src/core/doc.ts';
import { Maker } from '../src/core/maker.ts';
import { MATERIALS } from '../src/core/materials.ts';
import { arena, obstacle, ramp, steps, wall } from '../src/examples/terrain.ts';

const mj = await loadMujoco();
const DEG = Math.PI / 180;

/** 編成 MuJoCo 模型，回傳每顆零件的方塊在世界座標的八個角、x 軸方向 */
function geometry(doc: Doc) {
  const c = compile(doc, resolveAll(doc)), m = mj.MjModel.from_xml_string(c.xml)!, d = new mj.MjData(m);
  try {
    mj.mj_kinematics(m, d);
    const out = new Map<string, { corners: number[][]; xaxis: number[]; center: number[] }>();
    for (const p of doc.parts) {
      const b = mj.mj_name2id(m, 1, `r_${p.id}`);
      expect(m.body_geomnum[b]).toBe(1);
      const g = m.body_geomadr[b], x = d.geom_xpos as Float64Array, R = d.geom_xmat as Float64Array, s = m.geom_size as Float64Array;
      const pos = [x[g * 3], x[g * 3 + 1], x[g * 3 + 2]], r = R.slice(g * 9, g * 9 + 9), h = [s[g * 3], s[g * 3 + 1], s[g * 3 + 2]];
      const corners: number[][] = [];
      for (const i of [-1, 1]) for (const j of [-1, 1]) for (const k of [-1, 1]) { const v = [i * h[0], j * h[1], k * h[2]]; corners.push([0, 1, 2].map((a) => pos[a] + r[a * 3] * v[0] + r[a * 3 + 1] * v[1] + r[a * 3 + 2] * v[2])); }
      out.set(p.id, { corners, xaxis: [r[0], r[3], r[6]], center: pos });
    }
    return out;
  } finally { d.delete(); m.delete(); }
}
const low = (c: number[][]) => Math.min(...c.map((v) => v[2]));
const high = (c: number[][]) => Math.max(...c.map((v) => v[2]));

describe('場地幾何（由編出的 MuJoCo 模型量）', () => {
  test.each([5, 15, 30])('斜坡 %s°：坡角正確、貼地不懸空、支撐塊頂到坡面', (deg) => {
    const m = new Maker('坡'), r = ramp(m, deg, { length: 1.5, width: 0.5, x: 0.3, y: -0.2, yaw: 40 });
    // MuJoCo XML 只寫到 9 位有效數字，所以比到 µm（6 位小數）
    const g = geometry(m.doc), deck = g.get(r.deck)!, post = g.get('ramp_post')!;
    expect(m.doc.parts.every((p) => p.fixed && !p.parent)).toBe(true);
    // 坡面板 x 軸與水平面的夾角就是坡角，方向朝 yaw
    expect(Math.asin(deck.xaxis[2]) / DEG).toBeCloseTo(deg, 6);
    expect(Math.atan2(deck.xaxis[1], deck.xaxis[0]) / DEG).toBeCloseTo(40, 6);
    // 坡面最低點剛好在地面，不穿地也不懸空；支撐塊站在地上
    expect(low(deck.corners)).toBeCloseTo(0, 6);
    expect(low(post.corners)).toBeCloseTo(0, 6);
    // 低端下緣在指定位置
    const lowest = deck.corners.filter((v) => Math.abs(v[2]) < 1e-9);
    expect(lowest).toHaveLength(2);
    expect((lowest[0][0] + lowest[1][0]) / 2).toBeCloseTo(0.3, 6);
    expect((lowest[0][1] + lowest[1][1]) / 2).toBeCloseTo(-0.2, 6);
    // 坡高 = 長·sinθ（下緣），坡面上緣高端 = 長·sinθ + 厚·cosθ
    expect(high(deck.corners)).toBeCloseTo(1.5 * Math.sin(deg * DEG) + 0.012 * Math.cos(deg * DEG), 6);
    expect(r.high[2] - r.low[2]).toBeCloseTo(1.5 * Math.sin(deg * DEG), 6);
    // 支撐塊頂面碰到坡面下緣：頂面靠低端那條邊正好在坡面下緣的線上
    const a = deg * DEG, topIn = post.corners.filter((v) => v[2] > 1e-9).map((v) => { const dx = v[0] - 0.3, dy = v[1] + 0.2; return dx * Math.cos(40 * DEG) + dy * Math.sin(40 * DEG); });
    const u = Math.min(...topIn), postTop = high(post.corners);
    expect(postTop).toBeCloseTo(u * Math.tan(a), 6);
  });
  test('MuJoCo 干涉檢查：斜坡、台階、牆、障礙物互相不穿過', () => {
    const m = new Maker('場地');
    arena(m);
    expect(interference(mj, m.doc)).toEqual([]);
    const g = geometry(m.doc);
    for (const [id, v] of g) expect(low(v.corners), id).toBeCloseTo(0, 6);
  });
  test('台階：每級高度、級深正確，全部站在地上', () => {
    const m = new Maker('台階'), s = steps(m, 0.04, 5, { depth: 0.3, width: 0.7, landing: 0.5, x: 1, y: 0.5, yaw: 90 });
    const g = geometry(m.doc);
    expect(s.ids).toHaveLength(5);
    s.ids.forEach((id, i) => {
      const c = g.get(id)!.corners;
      expect(low(c)).toBeCloseTo(0, 6);
      expect(high(c)).toBeCloseTo(0.04 * (i + 1), 6);
      // yaw 90°：往 +y 爬，前緣在 y = 0.5 + 0.3·i
      expect(Math.min(...c.map((v) => v[1]))).toBeCloseTo(0.5 + 0.3 * i, 6);
      expect(Math.max(...c.map((v) => v[0])) - Math.min(...c.map((v) => v[0]))).toBeCloseTo(0.7, 6);
    });
    expect(s.top).toBeCloseTo(0.2, 12);
    expect(s.nosings[2]).toEqual([expect.closeTo(1, 6), expect.closeTo(1.1, 6), expect.closeTo(0.12, 6)]);
    expect(interference(mj, m.doc)).toEqual([]);
  });
  test('牆與障礙物站在地上，尺寸正確', () => {
    const m = new Maker('牆'), w = wall(m, [0, 0], [1, 1], { height: 0.25, thick: 0.02 }), b = obstacle(m, [0.1, 0.2, 0.08], { x: 2, y: 0, yaw: 30 });
    const g = geometry(m.doc);
    expect(low(g.get(w)!.corners)).toBeCloseTo(0, 6);
    expect(high(g.get(w)!.corners)).toBeCloseTo(0.25, 6);
    expect(Math.atan2(g.get(w)!.xaxis[1], g.get(w)!.xaxis[0]) / DEG).toBeCloseTo(45, 6);
    expect(low(g.get(b)!.corners)).toBeCloseTo(0, 6);
    expect(high(g.get(b)!.corners)).toBeCloseTo(0.08, 6);
  });
  test('超出板件尺寸、重複編號、不存在的材料都直接報錯', () => {
    const m = new Maker('錯');
    expect(() => ramp(m, 10, { length: 6 })).toThrow('超出板件範圍');
    expect(() => steps(m, 0.02, 0)).toThrow('級數');
    ramp(m, 10);
    expect(() => ramp(m, 10)).toThrow('已經用過');
    expect(() => obstacle(m, [0.1, 0.1, 0.1], { material: 'unobtainium' })).toThrow('沒有');
  });
});

describe('物理：方塊放在斜坡上，tanθ 與 μ', () => {
  /** 鋁方塊放在鋁坡面上跑 1 秒，回傳沿坡往下的位移與等效摩擦係數 */
  function slide(deg: number, seconds = 1) {
    const m = new Maker('滑'), r = ramp(m, deg, { length: 1.5, width: 0.3, material: 'al' });
    m.add('blk', 'plate', { name: '方塊', material: 'al', design: { x: 0.05, y: 0.05, z: 0.02 }, world: r.at(1.0, 0.01) });
    const c = compile(m.doc, resolveAll(m.doc)), model = mj.MjModel.from_xml_string(c.xml)!, d = new mj.MjData(model);
    try {
      const gid = (body: string) => model.body_geomadr[mj.mj_name2id(model, 1, body)], fr = model.geom_friction as Float64Array;
      // 兩個 geom priority 相同，MuJoCo 取兩者摩擦的較大值
      const mu = Math.max(fr[gid('r_blk') * 3], fr[gid(`r_${r.deck}`) * 3]);
      const q = d.qpos as Float64Array, x0 = [q[0], q[2]], n = Math.round(seconds / model.opt.timestep);
      // 先讓接觸穩定 0.02 s，再從那時候量
      for (let i = 0; i < 40; i++) mj.mj_step(model, d);
      const x1 = [q[0], q[2]], t1 = d.time;
      for (let i = 0; i < n; i++) mj.mj_step(model, d);
      const a = deg * DEG, along = (p: number[]) => -(p[0] * Math.cos(a) + p[1] * Math.sin(a));
      return { mu, settle: along(x1) - along(x0), moved: along([q[0], q[2]]) - along(x1), t: d.time - t1, a };
    } finally { d.delete(); model.delete(); }
  }
  const mu = MATERIALS.al.friction.value, critical = Math.atan(mu) / DEG;

  test('材料表的摩擦係數有進模型', () => {
    expect(slide(10, 0.01).mu).toBeCloseTo(mu, 6);
  });
  test.each([10, critical - 3])('%s°（tanθ < μ）：方塊不動', (deg) => {
    const s = slide(deg);
    expect(Math.tan(deg * DEG)).toBeLessThan(mu);
    // 軟接觸會有一點點蠕動，1 秒內要小於 0.5 mm
    expect(Math.abs(s.moved)).toBeLessThan(0.0005);
  });
  test.each([critical + 3, 30])('%s°（tanθ > μ）：方塊下滑，加速度 = g(sinθ − μcosθ)', (deg) => {
    const s = slide(deg), want = G * (Math.sin(s.a) - mu * Math.cos(s.a));
    expect(Math.tan(deg * DEG)).toBeGreaterThan(mu);
    expect(s.moved).toBeGreaterThan(0.05);
    // 起始已有速度 v1，用 s = v1·t + a·t²/2 的上下界：只看 a 不超過理論值太多、也不小於太多
    const got = (2 * s.moved) / s.t ** 2;
    expect(got).toBeGreaterThan(want * 0.9);
    expect(got).toBeLessThan(want * 1.15);
  });
});
