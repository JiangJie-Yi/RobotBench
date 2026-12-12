/** 致動器物理模型：用解析解或規格書數值檢查 */
import { describe, expect, test } from 'vitest';
import * as stepper from '../src/core/models/stepper.ts';
import * as bldc from '../src/core/models/bldc.ts';
import * as pneu from '../src/core/models/pneumatic.ts';
import * as hyd from '../src/core/models/hydraulic.ts';
import * as tendon from '../src/core/models/tendon.ts';
import * as spring from '../src/core/models/spring.ts';
import { Heat } from '../src/core/thermal.ts';

// ── 步進馬達：Pololu 2267（SY42STH38-1684A）＋ DRV8825，24 V、1.68 A
const SY38: stepper.StepperParams = { steps: 200, R: 1.65, L: 3.2e-3, rated: 1.68, holding: 0.36, detent: 0.012, J: 54e-7, B: 2e-4, Vs: 24, I: 1.68, microsteps: 16, rds: 0.4, quiescent: 0.005 };
describe('步進馬達', () => {
  test('靜止時把轉子扭離平衡點，回復扭矩最大值 = 保持轉矩（細分：k_m·I）', () => {
    const s = stepper.stepperInit(), Nr = stepper.rotorTeeth(SY38);
    let st = s, best = 0;
    // 先讓電流建立
    for (let i = 0; i < 40; i++) st = stepper.step(SY38, st, { pulses: 0, enable: true, theta: 0, omega: 0 }, 5e-4).state;
    for (let k = 0; k <= 90; k++) {
      const th = ((k / 90) * (Math.PI / 2)) / Nr, r = stepper.step(SY38, st, { pulses: 0, enable: true, theta: th, omega: 0 }, 5e-4);
      best = Math.max(best, Math.abs(r.torque));
    }
    expect(best).toBeGreaterThan(stepper.holdingAt(SY38) * 0.97);
    expect(best).toBeLessThan(stepper.holdingAt(SY38) + SY38.detent + 1e-9);
    // 規格書的保持轉矩是兩相各通額定電流：驅動器全步時每相 I/√2（R-013），所以設定電流要 √2 × 額定
    expect(stepper.holdingAt({ ...SY38, microsteps: 1, I: SY38.rated * Math.SQRT2 })).toBeCloseTo(SY38.holding, 9);
  });
  test('相電流追上命令，銅損 = R·(i_a² + i_b²)', () => {
    let st = stepper.stepperInit(), r!: stepper.StepperOut;
    for (let i = 0; i < 40; i++) { r = stepper.step(SY38, st, { pulses: 0, enable: true, theta: 0, omega: 0 }, 5e-4); st = r.state; }
    expect(Math.hypot(r.ia, r.ib)).toBeCloseTo(1.68, 3);
    expect(r.heat).toBeCloseTo(1.65 * 1.68 ** 2, 2);
    // 電源電流 = (銅損 + 驅動器損) / Vs + 靜態電流
    expect(r.current).toBeCloseTo((r.heat + r.heatDriver) / 24 + 0.005, 3);
  });
  // 先用 1 秒爬升到目標步率，再用 0.2 秒把固定方向的負載加上去（測功機的作法）
  const sweep = (rate: number, load: number) => stepper.spin(SY38, { rate: (t) => Math.min(rate, t * rate), load: (t) => (t < 1.05 ? 0 : load * Math.min(1, (t - 1.05) / 0.2)), time: 1.6 }).lost;
  test.each([400, 1000, 2000])('%i 全步／秒：負載小於拉出轉矩不失步，超過就失步', (rate) => {
    expect(sweep(rate, 0.85 * stepper.pullOut(SY38, rate, 'lower'))).toBe(0);
    expect(sweep(rate, 1.1 * stepper.pullOut(SY38, rate, 'upper'))).toBeGreaterThan(0);
  });
  test('拉出轉矩隨轉速下降（電感與反電動勢讓電流追不上）', () => {
    const at = (r: number) => stepper.pullOut(SY38, r, 'upper');
    expect(at(5000)).toBeLessThan(at(2000)); expect(at(2000)).toBeLessThan(at(200));
    expect(at(1e5)).toBe(0);
  });
  test('規格書拉出曲線（24 V、1.68 A、半步）：模擬與曲線讀值同量級', () => {
    // 規格書圖表讀值（目視讀圖，誤差大）：1200 pps → 約 24 N·cm、4000 pps → 約 19.5 N·cm；半步 pps = 全步率 × 2
    const half = { ...SY38, microsteps: 2 };
    for (const [pps, ncm] of [[1200, 24], [4000, 19.5]]) {
      const t = stepper.pullOut(half, pps / 2, 'upper') * 100;
      expect([pps, t]).toEqual([pps, expect.any(Number)]);
      expect(t / ncm).toBeGreaterThan(0.5); expect(t / ncm).toBeLessThan(1.6);
    }
  });
  test('沒有致能時電流歸零、沒有扭矩（只剩定位轉矩）', () => {
    let st = stepper.stepperInit();
    for (let i = 0; i < 40; i++) st = stepper.step(SY38, st, { pulses: 0, enable: true, theta: 0, omega: 0 }, 5e-4).state;
    let r!: stepper.StepperOut;
    for (let i = 0; i < 40; i++) { r = stepper.step(SY38, st, { pulses: 0, enable: false, theta: 0.01, omega: 0 }, 5e-4); st = r.state; }
    expect(Math.hypot(r.ia, r.ib)).toBeLessThan(1e-6);
    expect(Math.abs(r.torque)).toBeLessThanOrEqual(SY38.detent + 1e-9);
  });
  test('發熱接到 thermal.ts：連續保持時繞組溫升 = 功率 × 熱阻', () => {
    const h = new Heat('m', 'winding', 2, 6, 10 / 2, 300 / 6, 130, 25);
    let st = stepper.stepperInit(), p = 0;
    for (let i = 0; i < 40; i++) { const r = stepper.step(SY38, st, { pulses: 0, enable: true, theta: 0, omega: 0 }, 5e-4); st = r.state; p = r.heat; }
    for (let t = 0; t < 4000; t += 0.5) h.step(p, 0.5);
    expect(h.tw - 25).toBeCloseTo(p * 8, 0);
  });
});

// ── 無刷：ODrive D5065（270 KV、39 mΩ 相、16 µH 相）
const D5065: bldc.BldcParams = { kv: 270, Rll: 0.078, Lll: 32e-6, I0: 1.0, polePairs: 7, J: 1.1e-4, mode: 'sixstep', limit: 45, ron: 0.004, reversible: true, quiescent: 0.05 };
function spinUp(p: bldc.BldcParams, v: number, cmd: number, load = 0, time = 3) {
  let s = bldc.bldcInit(), w = 0, r!: bldc.BldcOut;
  const dt = 5e-4;
  for (let t = 0; t < time; t += dt) { r = bldc.step(p, s, { cmd, vdc: v, omega: w }, dt); s = r.state; w += ((r.torque - load) / p.J) * dt; }
  return { w, r };
}
describe('無刷馬達＋電調', () => {
  test('六步換相：空載轉速 ≈ Kv × V（扣掉 R·I0）', () => {
    const { w } = spinUp(D5065, 24, 1);
    expect(w).toBeCloseTo(bldc.noLoadSpeed(D5065, 24), 0);
    expect((w * 30) / Math.PI / (270 * 24)).toBeGreaterThan(0.98);
  });
  test('FOC：空載轉速同樣 ≈ Kv × V；每安培扭矩 = 0.866·Ke ≈ 原廠 0.031 N·m/A', () => {
    const p = { ...D5065, mode: 'foc' as const };
    const { w } = spinUp(p, 24, 1);
    expect((w * 30) / Math.PI / (270 * 24)).toBeGreaterThan(0.95);
    expect((w * 30) / Math.PI / (270 * 24)).toBeLessThan(1.001);
    expect(bldc.kt(p)).toBeCloseTo(0.0306, 3);
  });
  test('堵轉：電調限流，扭矩 = Kt × 限流 − 空載損失', () => {
    const r0 = bldc.step(D5065, bldc.bldcInit(), { cmd: 1, vdc: 24, omega: 0 }, 0.01), r = bldc.step(D5065, r0.state, { cmd: 1, vdc: 24, omega: 0 }, 0.01);
    expect(r.phase).toBeCloseTo(45, 1);
    expect(r.state.limited).toBe(true);
    // 靜止時空載損失（tanh 平滑）為 0
    expect(r.torque).toBeCloseTo(bldc.ke(D5065) * 45, 2);
  });
  test('效率：輸出功率 < 電源功率，差額 = 馬達與電調發熱', () => {
    const { w, r } = spinUp(D5065, 24, 0.7, 0.3);
    const pout = r.torque * w, pin = r.current * 24;
    expect(pout).toBeGreaterThan(0); expect(pout / pin).toBeLessThan(1);
    expect(pin - pout).toBeCloseTo(r.heat + r.heatEsc + 0.05 * 24, 0);
  });
  test('反電動勢超過電源電壓（下坡被帶著轉）時電流反向回生', () => {
    const w = 1.2 * bldc.kvRad(270) * 24, r = bldc.step(D5065, bldc.bldcInit(), { cmd: 1, vdc: 24, omega: w }, 0.01);
    expect(r.torque).toBeLessThan(0); expect(r.current).toBeLessThan(0.05);
  });
  test('不能反轉的電調：負命令當 0', () => {
    const p = { ...D5065, reversible: false }, r = bldc.step(p, bldc.bldcInit(), { cmd: -1, vdc: 24, omega: 0 }, 0.01);
    expect(Math.abs(r.torque)).toBeLessThan(1e-9);
    expect(bldc.throttle(1000, false)).toBe(0); expect(bldc.throttle(2000, false)).toBe(1); expect(bldc.throttle(1500, true)).toBe(0);
  });
});

// ── 氣壓缸：缸徑 16 mm、桿 6 mm（SMC CJ2B16 尺寸）
const CJ2: pneu.PneuParams = { bore: 0.016, rod: 0.006, stroke: 0.05, deadA: 1.5e-6, deadB: 1.5e-6, C: pneu.dm3sbar(0.5), b: 0.3, valve: '5/3', Fs: 6, Fc: 4, cv: 20, n: 1.2, coilW: 0.35, coilV: 24 };
describe('氣壓缸', () => {
  test('出力 = 壓力 × 面積 − 摩擦（SMC 理論出力：缸徑 16、0.5 MPa 伸出 101 N、縮回 87 N）', () => {
    const P = 0.5e6 + pneu.P_ATM, { AA, AB } = pneu.areas(CJ2);
    expect(pneu.pressureForce(CJ2, P, pneu.P_ATM)).toBeCloseTo(0.5e6 * AA, 6);
    expect(0.5e6 * AA).toBeCloseTo(100.5, 0); expect(0.5e6 * AB).toBeCloseTo(86.4, 0);
    expect(pneu.staticThrust(CJ2, P, pneu.P_ATM)).toBeCloseTo(0.5e6 * AA - CJ2.Fs, 6);
  });
  test('ISO 6358：阻流時流量 = C·p₁·ρ₀，與下游壓力無關；p₂/p₁ = b 處連續', () => {
    const C = pneu.dm3sbar(1), p1 = 6e5;
    expect(pneu.massFlow(C, 0.3, p1, 1e5)).toBeCloseTo(C * p1 * pneu.RHO0, 12);
    expect(pneu.massFlow(C, 0.3, p1, 1.7e5)).toBeCloseTo(C * p1 * pneu.RHO0, 12);
    expect(pneu.phi(0.3 + 1e-9, 0.3)).toBeCloseTo(1, 6);
    expect(pneu.phi(0.65, 0.3)).toBeCloseTo(Math.sqrt(1 - 0.25), 9);
    expect(pneu.massFlow(C, 0.3, 1e5, 6e5)).toBeLessThan(0);
  });
  test('密閉缸室被壓縮：p·V^n 不變', () => {
    const p = { ...CJ2, n: 1.4 }, s0 = { pA: 3e5, pB: 3e5 };
    // 中封閥（命令 0），活塞從 30 mm 以 0.1 m/s 縮回 10 mm
    let s = s0, x = 0.03;
    for (let i = 0; i < 200; i++) { s = pneu.step(p, s, { u: 0, ps: 7e5, x, v: -0.1 }, 5e-4).state; x -= 0.1 * 5e-4; }
    const { AA } = pneu.areas(p), V0 = p.deadA + AA * 0.03, V1 = p.deadA + AA * x;
    expect(s.pA / (3e5 * (V0 / V1) ** 1.4)).toBeCloseTo(1, 2);
  });
  test('伸出到底：A 側壓力回到供氣壓，靜止出力 = 理論 − 靜摩擦', () => {
    let s = pneu.pneuInit(), r!: pneu.PneuOut;
    for (let i = 0; i < 2000; i++) { r = pneu.step(CJ2, s, { u: 1, ps: 0.5e6 + pneu.P_ATM, x: CJ2.stroke, v: 0 }, 5e-4); s = r.state; }
    expect(s.pA).toBeCloseTo(0.5e6 + pneu.P_ATM, -3);
    expect(s.pB).toBeCloseTo(pneu.P_ATM, -3);
    expect(r.current).toBeCloseTo(0.35 / 24, 9); expect(r.heat).toBeCloseTo(0.35, 9);
  });
  test('帶質量伸出：會加速、到行程端；有緩衝時末端速度比沒有緩衝慢', () => {
    const run = (p: pneu.PneuParams) => {
      let s = pneu.pneuInit(), x = 0, v = 0, vEnd = 0;
      const m = 0.5;
      for (let t = 0; t < 1 && x < p.stroke; t += 1e-4) {
        const r = pneu.step(p, s, { u: 1, ps: 0.5e6 + pneu.P_ATM, x, v }, 1e-4); s = r.state;
        v += (r.force / m) * 1e-4; x += v * 1e-4; vEnd = v;
      }
      return { x, vEnd };
    };
    // 閥 C = 0.1 dm³/(s·bar)，緩衝 10 mm、針閥 0.01：末端速度降到不到一半
    const slow = { ...CJ2, C: pneu.dm3sbar(0.1) }, free = run(slow), cush = run({ ...slow, cushion: 0.01, Ccushion: pneu.dm3sbar(0.01) });
    expect(free.x).toBeGreaterThanOrEqual(CJ2.stroke); expect(cush.x).toBeGreaterThanOrEqual(CJ2.stroke);
    expect(cush.vEnd).toBeLessThan(free.vEnd * 0.5);
  });
});

// ── 液壓缸
const HYD: hyd.HydParams = {
  bore: 0.025, rod: 0.012, stroke: 0.1, deadA: 5e-6, deadB: 5e-6, beta: 1.2e9, rho: 870, nu: 46e-6,
  disp: 1e-6, etaV: 0.9, etaM: 0.85, crack: 100e5, reliefGrad: 2e10, Qn: 10 / 60000, dpn: 10e5,
  lineP: { d: 0.006, L: 1 }, lineA: { d: 0.006, L: 0.5 }, leak: 1e-13, Fs: 50, Fc: 30, cv: 500, coilW: 10, coilV: 12,
};
describe('液壓缸', () => {
  test('管路壓損：層流符合 Hagen–Poiseuille；紊流用 Blasius', () => {
    const Q = 1e-6, d = 0.006, L = 1;
    expect(hyd.reynolds(Q, d, 46e-6)).toBeLessThan(2300);
    expect(hyd.lineDrop(Q, d, L, 870, 46e-6)).toBeCloseTo((128 * 870 * 46e-6 * L * Q) / (Math.PI * d ** 4), 6);
    const Qt = 3e-4, v = Qt / ((Math.PI * d * d) / 4), Re = hyd.reynolds(Qt, d, 10e-6);
    expect(Re).toBeGreaterThan(2300);
    expect(hyd.lineDrop(Qt, d, L, 870, 10e-6)).toBeCloseTo(0.3164 * Re ** -0.25 * (L / d) * 0.5 * 870 * v * v, 3);
  });
  test('無負載伸出速度 ≈ 泵流量 ÷ 活塞面積', () => {
    const w = 1500 * (Math.PI / 30), Qp = (HYD.disp * w) / (2 * Math.PI) * HYD.etaV, { AA } = hyd.hydAreas(HYD);
    let s = hyd.hydInit(), x = 0.01, v = 0;
    const m = 2;
    for (let t = 0; t < 0.3; t += 5e-4) { const r = hyd.step(HYD, s, { u: 1, pumpSpeed: w, x, v }, 5e-4); s = r.state; v += (r.force / m) * 5e-4; x += v * 5e-4; }
    expect(v / (Qp / AA)).toBeCloseTo(1, 1);
  });
  test('頂到底：壓力被溢流閥限制，出力 = 溢流壓力 × 面積 − 摩擦', () => {
    const w = 1500 * (Math.PI / 30), TIGHT = { ...HYD, leak: 0 }; // 不算內洩漏，流量全部經溢流閥
    let s = hyd.hydInit(), r!: hyd.HydOut;
    for (let i = 0; i < 400; i++) { r = hyd.step(TIGHT, s, { u: 1, pumpSpeed: w, x: HYD.stroke, v: 0 }, 5e-4); s = r.state; }
    const { AA } = hyd.hydAreas(HYD);
    // 全部流量從溢流閥走：p = 開啟壓力 + 泵流量 × 覆壓梯度；缸內壓力等於供油壓力（沒有流量就沒有壓損）
    expect(s.ps / (HYD.crack + r.pumpFlow * HYD.reliefGrad)).toBeCloseTo(1, 3);
    expect(s.pA / s.ps).toBeCloseTo(1, 2);
    expect(r.pressureForce / (s.ps * AA)).toBeCloseTo(1, 2);
    expect(r.reliefFlow / r.pumpFlow).toBeCloseTo(1, 3);
    // 全部流量從溢流閥回油箱：發熱 ≈ 泵軸功率（泵的液壓功率全部變熱）
    expect(r.heat).toBeCloseTo(r.pumpTorque * w + HYD.coilW, -1);
  });
  test('體積模數：封住的缸室被推 Δx，Δp = β·A·Δx / V', () => {
    let s = { pA: 20e5, pB: 0, ps: 0 }, x = 0.05;
    const { AA } = hyd.hydAreas(HYD), V = HYD.deadA + AA * x, dx = 1e-5, n = 20, v = -dx / (n * 5e-4);
    for (let i = 0; i < n; i++) { s = hyd.step({ ...HYD, leak: 0 }, s, { u: 0, pumpSpeed: 0, x, v }, 5e-4).state; x += v * 5e-4; }
    expect((s.pA - 20e5) / ((1.2e9 * AA * dx) / V)).toBeCloseTo(1, 1);
  });
  test('內洩漏：閥中封、A 側受壓時壓力隨時間衰減，衰減率 = β·k·Δp / V', () => {
    const p = { ...HYD, leak: 1e-12 }, { AA } = hyd.hydAreas(p), V = p.deadA + AA * 0.05;
    const r = hyd.step(p, { pA: 50e5, pB: 0, ps: 0 }, { u: 0, pumpSpeed: 0, x: 0.05, v: 0 }, 1e-4);
    // B 側也同時升壓，只看 A 側一開始的下降率
    expect((50e5 - r.state.pA) / 1e-4 / ((p.beta * p.leak * 50e5) / V)).toBeCloseTo(1, 1);
  });
});

// ── 線繩
describe('線繩／肌腱', () => {
  const T: tendon.TendonParams = { EA: 1e5, rest: 1, mu: 0.15, wrap: Math.PI, breaking: 2000 };
  test('張力比 = e^(μθ)（絞盤公式），方向由滑動決定', () => {
    const pull = tendon.step(T, tendon.tendonInit(), { length: 1.005, lengthRate: 0, slide: 0.1 }, 1e-3);
    expect(pull.force / pull.forceLoad).toBeCloseTo(Math.exp(0.15 * Math.PI), 6);
    const back = tendon.step(T, tendon.tendonInit(), { length: 1.005, lengthRate: 0, slide: -0.1 }, 1e-3);
    expect(back.forceLoad / back.force).toBeCloseTo(Math.exp(0.15 * Math.PI), 6);
    expect(tendon.capstan(0.15, Math.PI)).toBeCloseTo(1.6019, 3);
  });
  test('只能拉不能推：比原長短時張力為 0', () => {
    const r = tendon.step(T, tendon.tendonInit(), { length: 0.99, lengthRate: -1 }, 1e-3);
    expect(r.force).toBe(0); expect(r.forceLoad).toBe(0); expect(r.state.slack).toBe(true);
  });
  test('靜止時兩端張力相同 = EA·應變；超過斷裂強度就斷', () => {
    const r = tendon.step(T, tendon.tendonInit(), { length: 1.002, lengthRate: 0, slide: 0 }, 1e-3);
    expect(r.force).toBeCloseTo(200, 6); expect(r.forceLoad).toBeCloseTo(200, 6);
    const b = tendon.step(T, tendon.tendonInit(), { length: 1.03, lengthRate: 0, slide: 0 }, 1e-3);
    expect(b.state.broken).toBe(true); expect(b.force).toBe(0);
  });
});

// ── 彈簧
describe('彈簧與阻尼', () => {
  test('螺旋彈簧剛性 G·d⁴/(8D³N) 對照 Lee Spring LC 026EE 01M 型錄：1.092 ± 0.11 N/mm', () => {
    // 線徑 0.66 mm、外徑 9.53 mm（平均直徑 = 外徑 − 線徑）、有效 2.58 圈；琴鋼線 G = 11.5 Msi（Lee Spring 材料頁）
    const k = spring.helicalRate(11.5e6 * 6894.757, 0.00066, 0.00953 - 0.00066, 2.58) / 1000;
    expect(Math.abs(k - 1.092)).toBeLessThan(0.11);
  });
  test('壓縮彈簧：只能推，到密著變硬止擋', () => {
    const p: spring.SpringParams = { kind: 'compression', rate: 1000, free: 0.03, solid: 0.01 };
    expect(spring.step(p, spring.springInit(), { x: 0.02, v: 0 }, 1e-3).force).toBeCloseTo(10, 9);
    expect(spring.step(p, spring.springInit(), { x: 0.035, v: 0 }, 1e-3).force).toBe(0);
    const solid = spring.step(p, spring.springInit(), { x: 0.0099, v: 0 }, 1e-3);
    expect(solid.solid).toBe(true); expect(solid.state.overloaded).toBe(true); expect(solid.force).toBeGreaterThan(1000 * 0.0201);
  });
  test('拉伸彈簧：初拉力 + k·伸長，不能推', () => {
    const p: spring.SpringParams = { kind: 'extension', rate: 500, free: 0.04, initial: 2 };
    expect(spring.step(p, spring.springInit(), { x: 0.05, v: 0 }, 1e-3).force).toBeCloseTo(-(2 + 5), 9);
    expect(spring.step(p, spring.springInit(), { x: 0.03, v: 0 }, 1e-3).force).toBe(0);
  });
  test('扭轉彈簧：T = −k·θ；剛性公式 E·d⁴/(64·D·N)', () => {
    const p: spring.SpringParams = { kind: 'torsion', rate: 0.01, free: 0, maxDeflection: Math.PI / 2 };
    expect(spring.step(p, spring.springInit(), { x: 0.5, v: 0 }, 1e-3).torque).toBeCloseTo(-0.005, 12);
    expect(spring.torsionRate(200e9, 0.001, 0.01, 5)).toBeCloseTo((200e9 * 1e-12) / (64 * 0.01 * 5), 12);
  });
  test('阻尼器：力 = −c·v，發熱 = c·v²', () => {
    const r = spring.damper({ c: 50 }, 0.2);
    expect(r.force).toBeCloseTo(-10, 9); expect(r.heat).toBeCloseTo(2, 9);
  });
  test('Wahl 剪應力：C = 9 時 K_W ≈ 1.162', () => {
    const tau = spring.shearStress(10, 0.001, 0.009), base = (8 * 10 * 0.009) / (Math.PI * 1e-9);
    expect(tau / base).toBeCloseTo(1.162, 2);
  });
});
