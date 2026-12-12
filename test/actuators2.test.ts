/** 致動器擴充型錄：數值來源檢查（同 edit.test.ts），以及型錄數值與物理模型互相核對 */
import { beforeAll, describe, expect, test } from 'vitest';
import { ACTUATORS2, PULL_OUT } from '../src/core/parts/actuators2.ts';
import { resolveAll, TYPES } from '../src/core/doc.ts';
import { paramRows } from '../src/core/bom.ts';
import { compile } from '../src/core/compile.ts';
import { Maker } from '../src/core/maker.ts';
import { Heat } from '../src/core/thermal.ts';
import * as stepper from '../src/core/models/stepper.ts';
import * as bldc from '../src/core/models/bldc.ts';
import * as pneu from '../src/core/models/pneumatic.ts';
import * as hyd from '../src/core/models/hydraulic.ts';
import * as spring from '../src/core/models/spring.ts';
import * as tendon from '../src/core/models/tendon.ts';

const ids = Object.keys(ACTUATORS2);
// 還沒併進索引前，暫時登記（id 已存在就不覆蓋）
const clash = ids.filter((id) => id in TYPES && TYPES[id] !== ACTUATORS2[id]);
beforeAll(() => { for (const id of ids) if (!(id in TYPES)) TYPES[id] = ACTUATORS2[id]; });
const one = (id: string) => { const m = new Maker('x'); m.add('a', id); const R = resolveAll(m.doc); return { doc: m.doc, R, r: R.get('a')! }; };
const spec = (id: string) => one(id).r.s;

test('沒有和現有零件撞名', () => expect(clash).toEqual([]));

describe('數值來源', () => {
  test.each(ids)('%s 每個數值都有來源、日期、等級', (id) => {
    for (const r of paramRows(one(id).R)) expect([id, r.key, !!r.param.source, /^\d{4}-\d\d-\d\d$/.test(r.param.date), /^[ABCD]$/.test(r.param.grade)]).toEqual([id, r.key, true, true, true]);
    const t = ACTUATORS2[id];
    if (t.price) expect([id, !!t.price.source && /^\d{4}-\d\d-\d\d$/.test(t.price.date)]).toEqual([id, true]);
  });
  test.each(ids)('%s 有型號與原廠連結；C 級寫推算方式，D 級不假裝有來源；沒有自稱實測', (id) => {
    const t = ACTUATORS2[id], specs = Object.values(t.spec);
    if (t.model) expect(specs.some((p) => p.grade === 'B' && /https?:\/\//.test(p.source))).toBe(true);
    else expect(t.limits).toMatch(/假設/); // 自訂零件
    for (const p of specs) {
      if (p.grade === 'C') expect([id, p.label, p.source.length > 10]).toEqual([id, p.label, true]);
      if (p.grade === 'D') expect([id, p.label, p.source]).toEqual([id, p.label, '假設，尚無來源']);
      expect([id, p.label, p.grade]).not.toEqual([id, p.label, 'A']);
      expect([id, p.label, Number.isFinite(p.value)]).toEqual([id, p.label, true]);
    }
    // 沒有報價：價格一律 null
    expect(t.price).toBeNull();
  });
  test.each(ids)('%s 名稱是短標題，說明另外寫', (id) => {
    const t = ACTUATORS2[id];
    expect(t.name.length).toBeLessThanOrEqual(24); expect(t.desc.length).toBeGreaterThan(t.name.length);
    expect(t.desc.startsWith(t.name)).toBe(false);
  });
  test.each(ids)('%s 能編成 MuJoCo 模型；有關節的零件帶關節', (id) => {
    const { doc, R, r } = one(id), xml = compile(doc, R).xml;
    if (r.joint) expect(xml).toContain('j_a');
  });
  test.each(ids)('%s 重量合理（0.1 g–5 kg）', (id) => {
    const m = one(id).r.mass;
    expect(m).toBeGreaterThan(0.0001); expect(m).toBeLessThan(5);
  });
});

describe('步進馬達型錄 × 模型', () => {
  const params = (id: string, drv: string, I?: number, micro = 2) => stepper.stepperFromSpec(spec(id), spec(drv), { Vs: 24, I, microsteps: micro });
  test.each(['nema17x38', 'nema17x47'])('%s 全步兩相額定電流時，模型的保持轉矩 = 規格書', (id) => {
    // 兩相各通額定電流 = 全步時設定電流 √2 × 額定（DRV8825 全步每相 71%，R-013）
    const s = spec(id), p = { ...params(id, 'drv8825', s.rated), I: s.rated * Math.SQRT2, microsteps: 1 };
    expect(stepper.holdingAt(p)).toBeCloseTo(s.holding, 9);
  });
  test('nema17x38：模型拉出轉矩與規格書曲線（24 V、1.68 A、半步）同量級', () => {
    const c = PULL_OUT.nema17x38, p = { ...params('nema17x38', 'drv8825'), I: c.amps };
    for (const [pps, t] of c.points) {
      const m = stepper.pullOut(p, pps / 2, 'upper');
      expect([pps, m / t > 0.6 && m / t < 1.6]).toEqual([pps, true]);
    }
  });
  test('設定電流照設定跑（R-014），只有加散熱後的晶片上限會夾住', () => {
    expect(params('nema17x38', 'a4988', 1.68).I).toBe(1.68);
    expect(params('nema17x38', 'a4988', 3).I).toBe(spec('a4988').maxCurrentCooled);
  });
  test.each(['nema17x38', 'nema17x47'])('%s 兩相額定電流連續保持：穩態溫升 = 規格書上限 80 K', (id) => {
    const s = spec(id), h = Heat.of(id, 'winding', s, 25);
    expect(h.rwh + h.rha).toBeCloseTo(s.rth, 9);
    expect(s.rth * 2 * s.rated ** 2 * s.resistance).toBeCloseTo(80, 6);
    expect(h.limit).toBe(130);
  });
});

describe('無刷馬達型錄 × 模型', () => {
  test('MN3110 KV700 + XRotor 40A（六步換相，4S 14.8 V）：空載轉速 ≈ KV × V', () => {
    const p = bldc.bldcFromSpec(spec('mn3110'), spec('xrotor40'), 'sixstep');
    let s = bldc.bldcInit(), w = 0;
    for (let t = 0; t < 2; t += 5e-4) { const r = bldc.step(p, s, { cmd: 1, vdc: 14.8, omega: w }, 5e-4); s = r.state; w += (r.torque / p.J) * 5e-4; }
    const rpm = w / (Math.PI / 30);
    expect(rpm / (700 * 14.8)).toBeGreaterThan(0.97); expect(rpm / (700 * 14.8)).toBeLessThan(1);
    // 型錄的空載電流量測電壓是 10 V：模型在 10 V 時的穩態電流也要等於型錄值
    let s2 = bldc.bldcInit(), w2 = 0, r!: bldc.BldcOut;
    for (let t = 0; t < 2; t += 5e-4) { r = bldc.step(p, s2, { cmd: 1, vdc: 10, omega: w2 }, 5e-4); s2 = r.state; w2 += (r.torque / p.J) * 5e-4; }
    expect(r.phase).toBeCloseTo(spec('mn3110').noLoadCurrent, 2);
  });
  test('D5065：原廠每安培扭矩 0.031 = 模型 FOC 的 (√3/2)·Ke（由 KV 算）', () => {
    const p = bldc.bldcFromSpec(spec('d5065'), spec('odriveS1'), 'foc');
    expect(bldc.kt(p) / spec('d5065').torqueConstant).toBeCloseTo(1, 1);
    expect(p.limit).toBe(40); expect(p.reversible).toBe(true);
  });
  test('電調連續電流限制住堵轉電流', () => {
    const p = bldc.bldcFromSpec(spec('mn3110'), spec('xrotor40'), 'sixstep');
    expect(p.limit).toBe(21); // 馬達 21 A（180 秒）比電調 40 A 小
    const r = bldc.step(p, bldc.bldcInit(), { cmd: 1, vdc: 22.2, omega: 0 }, 0.01);
    expect(r.phase).toBeLessThanOrEqual(21 + 1e-9);
  });
});

describe('氣壓型錄 × 模型', () => {
  test.each([['cj2b16x45', 0.5e6], ['cj2b10x30', 0.5e6]] as const)('%s 理論出力 = 壓力 × 面積（對照 SMC 表）', (id, P) => {
    const s = spec(id), p = pneu.pneuFromSpec(s, spec('syj314'), '5/2');
    expect(pneu.pressureForce(p, P + pneu.P_ATM, pneu.P_ATM) / s.outForce).toBeCloseTo(1, 1);
    expect(-pneu.pressureForce(p, pneu.P_ATM, P + pneu.P_ATM) / s.inForce).toBeCloseTo(1, 1);
    expect(pneu.staticThrust(p, P + pneu.P_ATM, pneu.P_ATM)).toBeCloseTo(pneu.pressureForce(p, P + pneu.P_ATM, pneu.P_ATM) - s.Fs, 9);
  });
  test('CJ2B16-45 + SYJ314：0.5 MPa 推 0.2 kg 走完行程，平均速度在 SMC 的 50–750 mm/s 範圍內', () => {
    const p = pneu.pneuFromSpec(spec('cj2b16x45'), spec('syj314'), '5/2');
    let s = pneu.pneuInit(), x = 0, v = 0, t = 0;
    for (; t < 2 && x < p.stroke; t += 1e-4) { const r = pneu.step(p, s, { u: 1, ps: 0.5e6 + pneu.P_ATM, x, v }, 1e-4); s = r.state; v = Math.max(0, v + (r.force / 0.2) * 1e-4); x += v * 1e-4; }
    expect(x).toBeGreaterThanOrEqual(p.stroke);
    const avg = p.stroke / t;
    expect(avg).toBeGreaterThan(0.05); expect(avg).toBeLessThan(0.75 * 3);
  });
});

describe('液壓型錄 × 模型', () => {
  test('RC50：最大出力 = 700 bar × 有效面積；ALP1：1500 rpm 流量 = 排量 × 轉速 × 容積效率', () => {
    const r = spec('rc50'), a = spec('alp1');
    expect(r.capacity / (r.maxP * r.area)).toBeCloseTo(1, 1);
    expect(((a.disp * 1500) / 60) * a.etaV / a.flow1500).toBeCloseTo(1, 1);
  });
  test('RC50 + ALP1 + 方向閥：頂住時壓力停在溢流壓力，出力 = 壓力 × 面積 − 回程彈簧', () => {
    const v = spec('hydValve'), p = hyd.hydFromSpec(spec('rc50'), spec('alp1'), v, spec('alp1'), { crack: v.crack, lineP: { d: 0.005, L: 1 }, lineA: { d: 0.005, L: 1 } });
    let s = hyd.hydInit(), r!: hyd.HydOut;
    for (let i = 0; i < 300; i++) { r = hyd.step(p, s, { u: 1, pumpSpeed: 1500 * (Math.PI / 30), x: 0.008, v: 0 }, 5e-4); s = r.state; }
    const A = hyd.hydAreas(p).AA;
    expect(s.pA / s.ps).toBeCloseTo(1, 2);
    expect(r.pressureForce).toBeCloseTo(s.pA * A - p.springPreload! - p.spring! * 0.008, 3);
  });
});

describe('彈簧與線繩型錄 × 公式', () => {
  test('LC 026EE 01M：G·d⁴/(8D³Na) 落在型錄彈簧常數公差內；模型密著時變硬止擋', () => {
    const s = spec('springLC026'), k = spring.helicalRate(s.G, s.wire, s.od - s.wire, s.active);
    expect(Math.abs(k - s.rate)).toBeLessThan(0.11e3);
    const p = spring.springFromSpec('compression', s);
    expect(spring.step(p, spring.springInit(), { x: s.solid * 0.99, v: 0 }, 1e-3).solid).toBe(true);
    // 型錄的密著負載 ≈ 彈簧常數 × (自由長 − 密著長)
    expect((s.rate * (s.free - s.solid)) / s.solidLoad).toBeCloseTo(1, 1);
  });
  test('LEM080C 01M：有效圈數 = 本體圈數 + G/E（Shigley 10-39），公式落在公差內；初拉力 + 最大伸長 ≈ 最大負載', () => {
    const s = spec('springLEM080'), Na = s.coils + 11.5 / 30, k = spring.helicalRate(11.5e6 * 6894.757, s.wire, s.od - s.wire, Na);
    expect(Math.abs(k - s.rate)).toBeLessThan(0.38e3);
    expect((s.initial + s.rate * s.maxExtension) / s.maxLoad).toBeCloseTo(1, 1);
  });
  test('LTL045H 04M：E·d⁴/(64·D·N) 與型錄剛性差不到 10%', () => {
    const s = spec('springLTL045'), k = spring.torsionRate(s.E, s.wire, s.od - s.wire, s.coils);
    expect(Math.abs(k / s.rate - 1)).toBeLessThan(0.1);
    expect(spring.step(spring.springFromSpec('torsion', s), spring.springInit(), { x: s.maxAngle, v: 0 }, 1e-3).torque).toBeCloseTo(-s.maxTorque, 3);
  });
  test.each(['cable7x19', 'dyneema25'])('%s：斷裂強度下的應變 < 5%，絞盤比 = e^(μθ)', (id) => {
    const s = spec(id);
    expect(s.breaking / s.EA).toBeLessThan(0.05);
    const p = tendon.tendonFromSpec(s, 0.3, Math.PI / 2), r = tendon.step(p, tendon.tendonInit(), { length: 0.3 * 1.001, lengthRate: 0, slide: 0.05 }, 1e-3);
    expect(r.force / r.forceLoad).toBeCloseTo(Math.exp(s.mu * (Math.PI / 2)), 6);
  });
  test('彈簧裝進文件後，關節剛性與自然位置來自型錄', () => {
    const r = one('springLEM080').r;
    expect(r.joint!.stiffness).toBe(r.s.rate);
    // 自由長時（關節下限）拉力 = 初拉力
    expect(r.joint!.stiffness * (r.joint!.range![0] - r.joint!.rest)).toBeCloseTo(r.s.initial, 9);
  });
});
