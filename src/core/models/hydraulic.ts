/**
 * 液壓系統：定量泵 → 溢流閥 → 中封比例／開關閥 → 雙動液壓缸，含管路壓損、油的體積模數、內洩漏。純函式。
 *
 * 壓力一律用錶壓（Pa，油箱 = 0）。
 * - 泵流量 Q_p = 排量 × 轉速 × 容積效率；泵軸扭矩 = 排量·p_s / (2π·機械效率)（排量用 m³/rev）。
 * - 溢流閥：p ≤ 開啟壓力時不流；超過後 Q_r = (p − p_crack) / 壓力梯度（覆壓特性，線性）。
 * - 方向閥：每個通道 Q = u·Q_n·√(Δp/Δp_n)（額定流量 Q_n 在 Δp_n 時，比例閥常用寫法）；Δp 很小時改線性，避免數值抖動。
 * - 管路：雷諾數 Re < 2300 用 Hagen–Poiseuille Δp = 128μLQ/(πd⁴)；以上用 Blasius f = 0.3164·Re^−0.25，Δp = f·(L/d)·ρv²/2。
 * - 缸室：dp/dt = β_e / V · (Q_in − A·dx/dt − Q_leak)，β_e 是有效體積模數（含軟管膨脹與混入空氣，比純油低）。
 * - 內洩漏：Q_leak = k_L·(p_A − p_B)（層流間隙）。
 * - 供油節點視為準靜態（泵出口容積很小）：每個子步解 Q_p = Q_r + Q_A + Q_B。缸室用隱式尤拉（二分法），體積模數很大也穩定。
 * - 壓力下限 −0.95 bar（錶壓，接近真空＝氣穴），只截斷，不模擬氣泡。
 *
 * - 單動缸（彈簧回程）：桿徑 = 缸徑（B 側面積 0），回程彈簧力算進出力。
 * 不算：油溫變化（黏度固定）、閥芯動態與死區、配管容積的共振、外洩漏、泵脈動。
 */

export interface HydParams {
  bore: number; rod: number; stroke: number;
  /** 兩側死容積（m³），含閥到缸的管內容積 */
  deadA: number; deadB: number;
  /** 有效體積模數（Pa） */
  beta: number;
  /** 油密度（kg/m³）與動黏度（m²/s） */
  rho: number; nu: number;
  /** 泵排量（m³/rev）、容積效率、機械效率 */
  disp: number; etaV: number; etaM: number;
  /** 溢流閥開啟壓力（Pa）與覆壓梯度（Pa/(m³/s)） */
  crack: number; reliefGrad: number;
  /** 閥額定流量（m³/s）在 Δp_n（Pa）時 */
  Qn: number; dpn: number;
  /** 管路：泵到閥、閥到缸（每側）的內徑與長度（m） */
  lineP: { d: number; L: number }; lineA: { d: number; L: number };
  /** 內洩漏係數（m³/(s·Pa)） */
  leak: number;
  /** 摩擦（N、N、N·s/m） */
  Fs: number; Fc: number; cv: number;
  /** 電磁閥線圈（W、V）；比例閥可填最大值 */
  coilW: number; coilV: number;
  /** 單動缸的回程彈簧：剛性（N/m）與行程 0 時的預壓（N）；雙動缸不填 */
  spring?: number; springPreload?: number;
}
export interface HydState { pA: number; pB: number; ps: number }
export interface HydInput {
  /** 閥命令 −1…1（正＝P→A 伸出） */
  u: number;
  /** 泵轉速（rad/s） */
  pumpSpeed: number;
  /** 活塞位置（m，0 = 縮回）與速度（m/s，伸出為正） */
  x: number; v: number;
}
export interface HydOut {
  state: HydState;
  /** 桿端出力（N），已扣動摩擦 */
  force: number;
  pressureForce: number;
  /** 線圈電流（A） */
  current: number;
  /** 油路發熱（W）：溢流、節流、管路、洩漏、泵損失；加上線圈 */
  heat: number;
  /** 泵軸需要的扭矩（N·m），接到帶動泵的馬達 */
  pumpTorque: number;
  /** 泵流量、溢流量（m³/s） */
  pumpFlow: number; reliefFlow: number;
}

const FLOOR = -0.95e5;
export const hydAreas = (p: HydParams) => { const AA = (Math.PI * p.bore ** 2) / 4; return { AA, AB: AA - (Math.PI * p.rod ** 2) / 4 }; };
export const hydInit = (): HydState => ({ pA: 0, pB: 0, ps: 0 });

/** 管路壓損（Pa），Q 可正負 */
export function lineDrop(Q: number, d: number, L: number, rho: number, nu: number) {
  if (Q === 0 || L <= 0) return 0;
  const A = (Math.PI * d * d) / 4, v = Math.abs(Q) / A, Re = (v * d) / nu;
  const dp = Re < 2300 ? (128 * rho * nu * L * Math.abs(Q)) / (Math.PI * d ** 4) : 0.3164 * Re ** -0.25 * (L / d) * 0.5 * rho * v * v;
  return Math.sign(Q) * dp;
}
/** 雷諾數 */
export const reynolds = (Q: number, d: number, nu: number) => (4 * Math.abs(Q)) / (Math.PI * d * nu);

/** 閥口流量（m³/s），K = Q_n/√Δp_n；|Δp| < 小值時線性 */
function orifice(K: number, dp: number) {
  const lin = 2e4; // 0.2 bar 以下線性
  return Math.abs(dp) >= lin ? Math.sign(dp) * K * Math.sqrt(Math.abs(dp)) : (K * dp) / Math.sqrt(lin);
}
/** 閥口＋管路串聯：給總壓差，解流量。總壓降對流量單調遞增，用有夾範圍的牛頓法（通常 3–6 次收斂） */
function path(p: HydParams, K: number, dp: number, lines: { d: number; L: number }[]) {
  if (K <= 0 || dp === 0) return 0;
  const s = Math.sign(dp), D = Math.abs(dp), q0 = K * Math.sqrt(2e4);
  const total = (q: number) => { let x = q >= q0 ? (q / K) ** 2 : (q * Math.sqrt(2e4)) / K; for (const l of lines) x += lineDrop(q, l.d, l.L, p.rho, p.nu); return x; };
  let lo = 0, hi = orifice(K, D), q = hi;
  for (let i = 0; i < 30; i++) {
    const f = total(q) - D;
    if (Math.abs(f) < 1e-6 * D) break;
    if (f > 0) hi = q; else lo = q;
    const e = Math.max(q * 1e-6, 1e-15), g = (total(q + e) - total(q)) / e;
    let n = q - f / g;
    if (!(n > lo && n < hi)) n = (lo + hi) / 2;
    q = n;
  }
  return s * q;
}
const relief = (p: HydParams, ps: number) => (ps > p.crack ? (ps - p.crack) / p.reliefGrad : 0);

export function step(p: HydParams, s: HydState, u: HydInput, dt: number): HydOut {
  const { AA, AB } = hydAreas(p), x = Math.max(0, Math.min(p.stroke, u.x)), g = Math.max(-1, Math.min(1, u.u)), K = (Math.abs(g) * p.Qn) / Math.sqrt(p.dpn);
  const Qp = Math.max(0, (p.disp * u.pumpSpeed) / (2 * Math.PI)) * p.etaV;
  const VA = p.deadA + AA * x, VB = p.deadB + AB * (p.stroke - x);
  const lines = [p.lineP, p.lineA], back = [p.lineA];
  let { pA, pB, ps } = s, heat = 0, Qr = 0;
  const n = Math.max(1, Math.ceil(dt / 2.5e-4)), h = dt / n;
  // 給定供油壓力，A、B 兩側流入量
  const flowA = (ps: number, pA: number) => (g > 0 ? path(p, K, ps - pA, lines) : g < 0 ? -path(p, K, pA, back) : 0);
  const flowB = (ps: number, pB: number) => (g < 0 ? path(p, K, ps - pB, lines) : g > 0 ? -path(p, K, pB, back) : 0);
  for (let k = 0; k < n; k++) {
    // 供油節點準靜態：Q_p = Q_r + 進缸流量（單調遞增於 ps）
    const into = (x: number) => relief(p, x) + (g > 0 ? path(p, K, x - pA, lines) : g < 0 ? path(p, K, x - pB, lines) : 0);
    let lo = 0, hi = p.crack + Qp * p.reliefGrad + 1;
    for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (into(m) > Qp) hi = m; else lo = m; }
    ps = lo; Qr = relief(p, ps);
    // 缸室隱式尤拉：p_new = p + h·β/V·(Q(p_new) − A·v − leak(p_new))，每側單獨二分（另一側用舊值）
    const solve = (pOld: number, V: number, dV: number, q: (x: number) => number) => {
      let a = FLOOR, b = Math.max(pOld, ps, p.crack) * 2 + 1e7;
      const f = (x: number) => x - pOld - ((h * p.beta) / V) * (q(x) - dV);
      for (let i = 0; i < 45; i++) { const m = (a + b) / 2; if (f(m) > 0) b = m; else a = m; }
      return Math.max(FLOOR, a);
    };
    const nA = solve(pA, VA, AA * u.v, (x) => flowA(ps, x) - p.leak * (x - pB));
    const nB = solve(pB, VB, -AB * u.v, (x) => flowB(ps, x) + p.leak * (pA - x));
    pA = nA; pB = nB;
    // 發熱：泵送出的液壓功率 − 對活塞做的功（溢流、閥口、管路、回油、洩漏全部變成油溫）；不算壓縮儲能的進出
    heat += (ps * Qp - (pA * AA - pB * AB) * u.v) * h;
  }
  const pf = pA * AA - pB * AB - (p.springPreload ?? 0) - (p.spring ?? 0) * x, fr = p.Fc * Math.tanh(u.v / 1e-3) + p.cv * u.v;
  const pumpTorque = (p.disp * Math.max(0, ps)) / (2 * Math.PI * p.etaM);
  const pumpLoss = pumpTorque * Math.max(0, u.pumpSpeed) - ps * Qp;
  const on = g !== 0;
  return {
    state: { pA, pB, ps }, force: pf - fr, pressureForce: pf, current: on ? (Math.abs(g) * p.coilW) / p.coilV : 0,
    heat: heat / dt + pumpLoss + (on ? Math.abs(g) * p.coilW : 0), pumpTorque, pumpFlow: Qp, reliefFlow: Qr,
  };
}

/** 從型錄組參數：缸 spec、泵 spec、閥 spec、油 spec；配管與死容積由組裝決定 */
export function hydFromSpec(cyl: Record<string, number>, pump: Record<string, number>, valve: Record<string, number>, oil: Record<string, number>, o: { crack: number; lineP: { d: number; L: number }; lineA: { d: number; L: number }; beta?: number }): HydParams {
  return {
    bore: cyl.bore, rod: cyl.rod, stroke: cyl.stroke, deadA: cyl.deadA, deadB: cyl.deadB, beta: o.beta ?? oil.beta, rho: oil.rho, nu: oil.nu,
    disp: pump.disp, etaV: pump.etaV, etaM: pump.etaM, crack: o.crack, reliefGrad: valve.reliefGrad ?? 1e10, Qn: valve.Qn, dpn: valve.dpn,
    lineP: o.lineP, lineA: o.lineA, leak: cyl.leak, Fs: cyl.Fs, Fc: cyl.Fc, cv: cyl.cv, coilW: valve.coilW, coilV: valve.coilV, spring: cyl.spring, springPreload: cyl.springPreload,
  };
}
