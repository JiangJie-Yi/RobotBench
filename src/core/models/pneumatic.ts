/**
 * 雙動氣壓缸＋方向閥（5/2 單電控或 5/3 中封）。純函式，不碰 sim.ts。
 *
 * 閥的流量照 ISO 6358（音速傳導 C、臨界壓力比 b）：
 *   q_m = C·p₁·ρ₀·√(T₀/T₁)·φ，φ = 1（p₂/p₁ ≤ b，阻流），否則 φ = √(1 − ((p₂/p₁ − b)/(1 − b))²)
 *   ρ₀ = 1.185 kg/m³、T₀ = 293.15 K（ISO 8778 標準參考空氣）。p₂/p₁ 很接近 1 時改成線性（類似 ISO 6358-1:2013 的層流段），避免數值抖動。
 *   型錄 C 的單位 dm³/(s·bar) → m³/(s·Pa) 要乘 1e-8。
 * 缸室：多變過程 dp/dt = n·(R·T·q_m − p·dV/dt) / V，n = 1（等溫）… 1.4（絕熱）。氣體溫度固定在供氣溫度（不算熱交換）。
 * 出力：F = p_A·A_A − p_B·A_B − p_atm·(A_A − A_B) − 摩擦；A_A = πD²/4，A_B = π(D² − d²)/4。
 * 摩擦：靜摩擦 Fs、動摩擦 Fc（用 tanh 平滑）、黏滯 c·v。
 * 緩衝：活塞在離行程端 Lc 之內且朝該端移動時，那一側排氣改走緩衝針閥（C 串聯：1/C² = 1/C_閥² + 1/C_緩衝²）。
 *
 * 不算：管路容積與壓損（可加大死容積近似）、閥的反應時間（可由 sim 延遲命令）、溫度變化、密封隨壓力改變的摩擦。
 */

export const RHO0 = 1.185, T0 = 293.15, R_AIR = 287.05, P_ATM = 101325;
/** 型錄 dm³/(s·bar) → m³/(s·Pa) */
export const dm3sbar = (c: number) => c * 1e-8;

export interface PneuParams {
  /** 缸徑、桿徑、行程（m） */
  bore: number; rod: number; stroke: number;
  /** 兩側死容積（m³）：行程端時剩下的容積，含接頭與一段管 */
  deadA: number; deadB: number;
  /** 閥：音速傳導（m³/(s·Pa)）與臨界壓力比 */
  C: number; b: number;
  /** '5/2'：命令 > 0 伸出、否則縮回（單電控彈簧復歸）；'5/3'：0 為中封 */
  valve: '5/2' | '5/3';
  /** 緩衝長度（m）與緩衝針閥音速傳導；沒有就是橡膠墊（不減速） */
  cushion?: number; Ccushion?: number;
  /** 摩擦（N、N、N·s/m） */
  Fs: number; Fc: number; cv: number;
  /** 多變指數 */
  n: number;
  /** 線圈功率（W）與電壓（V） */
  coilW: number; coilV: number;
}
export interface PneuState { pA: number; pB: number }
export interface PneuInput {
  /** 閥命令 −1、0、1（或比例閥 −1…1） */
  u: number;
  /** 供氣壓力（絕對 Pa） */
  ps: number;
  /** 活塞位置（m，0 = 完全縮回）與速度（m/s，伸出為正），由物理引擎給 */
  x: number; v: number;
  /** 大氣壓（Pa），預設 101325 */
  patm?: number;
  /** 空氣溫度（K），預設 293.15 */
  T?: number;
}
export interface PneuOut {
  state: PneuState;
  /** 桿端出力（N，伸出方向為正），已扣摩擦 */
  force: number;
  /** 只有壓力造成的力（N） */
  pressureForce: number;
  /** 線圈電流（A） */
  current: number;
  /** 線圈發熱（W） */
  heat: number;
  /** 從氣源抽的質量流量（kg/s）與標準狀態流量（L/min ANR） */
  air: number; airNl: number;
}

export const areas = (p: PneuParams) => { const AA = (Math.PI * p.bore ** 2) / 4; return { AA, AB: AA - (Math.PI * p.rod ** 2) / 4 }; };
export const pneuInit = (patm = P_ATM): PneuState => ({ pA: patm, pB: patm });

/** ISO 6358 流量函數 φ（含接近 1 時的線性段） */
export function phi(r: number, b: number) {
  if (r <= b) return 1;
  const lam = 0.999;
  const f = (x: number) => Math.sqrt(Math.max(0, 1 - ((x - b) / (1 - b)) ** 2));
  return r < lam ? f(r) : (f(lam) * (1 - r)) / (1 - lam);
}
/** 質量流量（kg/s），由 p1 往 p2 為正（自動處理反向） */
export function massFlow(C: number, b: number, p1: number, p2: number, T = T0) {
  if (C <= 0 || p1 === p2) return 0;
  const [hi, lo, s] = p1 > p2 ? [p1, p2, 1] : [p2, p1, -1];
  return s * C * hi * RHO0 * Math.sqrt(T0 / T) * phi(lo / hi, b);
}
/** φ 在線性段（r > 0.999）的斜率上限：b ≥ 0 時 √(2·0.001/(1−b)) / 0.001 ≤ 60 */
const PHI_SLOPE = 60;
const series = (a: number, c: number) => (a <= 0 || c <= 0 ? 0 : 1 / Math.sqrt(1 / a ** 2 + 1 / c ** 2));

/** 純壓力力（N） */
export function pressureForce(p: PneuParams, pA: number, pB: number, patm = P_ATM) {
  const { AA, AB } = areas(p);
  return pA * AA - pB * AB - patm * (AA - AB);
}
/** 靜止時推得動的出力：壓力力扣掉靜摩擦（N） */
export function staticThrust(p: PneuParams, pA: number, pB: number, patm = P_ATM) {
  const f = pressureForce(p, pA, pB, patm);
  return Math.sign(f) * Math.max(0, Math.abs(f) - p.Fs);
}

export function step(p: PneuParams, s: PneuState, u: PneuInput, dt: number): PneuOut {
  const patm = u.patm ?? P_ATM, T = u.T ?? T0, { AA, AB } = areas(p), x = Math.max(0, Math.min(p.stroke, u.x));
  const cmd = p.valve === '5/2' ? (u.u > 0 ? 1 : -1) : Math.max(-1, Math.min(1, u.u)), g = Math.abs(cmd);
  // 緩衝：朝行程端移動、進入緩衝區時，該側排氣改走針閥
  const cushA = !!p.cushion && u.v < 0 && x < p.cushion, cushB = !!p.cushion && u.v > 0 && x > p.stroke - p.cushion!;
  const exA = cushA ? series(p.C, p.Ccushion ?? p.C) : p.C, exB = cushB ? series(p.C, p.Ccushion ?? p.C) : p.C;
  let { pA, pB } = s, air = 0, t = 0;
  while (t < dt - 1e-12) {
    const VA = p.deadA + AA * x, VB = p.deadB + AB * (p.stroke - x);
    // 進氣或排氣：伸出時 P→A、B→排氣；縮回反之
    const qA = cmd > 0 ? massFlow(g * p.C, p.b, u.ps, pA, T) : cmd < 0 ? -massFlow(g * exA, p.b, pA, patm, T) : 0;
    const qB = cmd < 0 ? massFlow(g * p.C, p.b, u.ps, pB, T) : cmd > 0 ? -massFlow(g * exB, p.b, pB, patm, T) : 0;
    // 自適應子步：φ 線性段的斜率約 PHI_SLOPE（每單位壓力比），dq/dp ≈ C·ρ₀·PHI_SLOPE → 時間常數 V / (n·R·T·C·ρ₀·PHI_SLOPE)；步長取 0.3 倍
    const k = (p.n * R_AIR * T * RHO0 * Math.max(p.C, 1e-12) * PHI_SLOPE) / Math.min(VA, VB);
    const h = Math.min(dt - t, 0.3 / Math.max(k, 1), 2e-4);
    const dA = (p.n * (R_AIR * T * qA - pA * AA * u.v)) / VA, dB = (p.n * (R_AIR * T * qB + pB * AB * u.v)) / VB;
    pA = Math.max(1000, pA + dA * h); pB = Math.max(1000, pB + dB * h);
    air += (Math.max(0, cmd > 0 ? qA : 0) + Math.max(0, cmd < 0 ? qB : 0)) * h;
    t += h;
  }
  const Fp = pressureForce(p, pA, pB, patm), fr = p.Fc * Math.tanh(u.v / 1e-3) + p.cv * u.v;
  const on = p.valve === '5/2' ? cmd > 0 : cmd !== 0, current = on ? p.coilW / p.coilV : 0;
  const mdot = air / dt;
  return { state: { pA, pB }, force: Fp - fr, pressureForce: Fp, current, heat: on ? p.coilW : 0, air: mdot, airNl: (mdot / RHO0) * 60000 };
}

/** 從型錄組參數：缸 spec（bore、rod、stroke、deadA、deadB、cushion?、Fs、Fc、cv）＋閥 spec（C 為 dm³/(s·bar)、b、coilW、coilV） */
export function pneuFromSpec(cyl: Record<string, number>, valve: Record<string, number>, type: '5/2' | '5/3', n = 1.2): PneuParams {
  return {
    bore: cyl.bore, rod: cyl.rod, stroke: cyl.stroke, deadA: cyl.deadA, deadB: cyl.deadB, cushion: cyl.cushion || undefined, Ccushion: cyl.Ccushion ? dm3sbar(cyl.Ccushion) : undefined,
    C: dm3sbar(valve.C), b: valve.b, valve: type, Fs: cyl.Fs, Fc: cyl.Fc, cv: cyl.cv, n, coilW: valve.coilW, coilV: valve.coilV,
  };
}
