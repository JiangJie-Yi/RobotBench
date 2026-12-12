/**
 * 兩相混合式步進馬達＋電流斬波驅動器。純函式，不碰 sim.ts。
 *
 * 電氣（每相）：v = R·i + L·di/dt + e
 *   e_a = −k_m·ω·sin(N_r·θ)，e_b = k_m·ω·cos(N_r·θ)，N_r = 每轉全步數 ÷ 4（轉子齒數，200 步 → 50）
 * 扭矩：T = k_m·(−i_a·sin N_rθ + i_b·cos N_rθ) − T_detent·sin(4N_rθ) − B·ω
 *   k_m 由保持轉矩反推：規格書保持轉矩是兩相都通額定電流（全步、兩相激磁）→ T_hold = √2·k_m·I_rated。
 * 驅動器：每相一個 H 橋，供電 ±Vs；電流命令 i_a* = I·cos φ、i_b* = I·sin φ，φ = 細分位置 × 90°／細分數。
 *   斬波用「這個子步長內剛好追到命令所需的平均電壓」近似，電壓夾在 ±Vs（等效 PWM 平均，不模擬斬波頻率紋波）。
 *   高速時電感與反電動勢讓電流追不上，扭矩自然下降 → 拉出轉矩曲線不是查表，而是由 R、L、k_m、Vs 算出來。
 * 失步：轉子落後命令超過半個電氣週期（2 個全步）就會滑到下一個平衡點；每次滑掉 4 個全步。
 *
 * 不算：鐵損（只用 B·ω 的黏滯近似）、磁飽和、斬波衰減模式（慢衰減／混合衰減）造成的電流失真、共振區的細節。
 */
import { ALPHA_CU } from '../thermal.ts';

export interface StepperParams {
  /** 每轉全步數（1.8° → 200） */
  steps: number;
  /** 相電阻（Ω，20 °C） */
  R: number;
  /** 相電感（H） */
  L: number;
  /** 額定相電流（A） */
  rated: number;
  /** 保持轉矩（N·m，兩相額定電流） */
  holding: number;
  /** 定位轉矩（N·m），不通電時的頓轉 */
  detent: number;
  /** 轉子慣量（kg·m²） */
  J: number;
  /** 黏滯阻尼（N·m·s/rad），鐵損與軸承的近似 */
  B?: number;
  /** 驅動器：供電（V） */
  Vs: number;
  /** 驅動器：設定的相電流峰值（A） */
  I: number;
  /** 驅動器：細分數（1 = 全步兩相激磁，2、4、8…） */
  microsteps: number;
  /** 驅動器：上下橋導通電阻和（Ω），算驅動器發熱 */
  rds?: number;
  /** 驅動器：靜態電流（A） */
  quiescent?: number;
}
export interface StepperState {
  ia: number; ib: number;
  /** 命令位置（細分數） */
  pos: number;
  /** 起始時的轉子角，用來算命令角 */
  theta0: number;
  /** 累計失步（全步，正＝落後） */
  lost: number;
}
export interface StepperInput {
  /** 這段時間送進來的脈衝數（正＝正轉、負＝反轉；方向腳由正負號表示） */
  pulses: number;
  /** 致能（低電位致能的 EN 腳，由接線層轉成 true/false） */
  enable: boolean;
  /** 轉子角（rad，馬達軸）與角速度（rad/s），由物理引擎給 */
  theta: number;
  omega: number;
  /** 實際供電電壓；沒給就用 Vs */
  vs?: number;
  /** 繞組溫度（°C），用來修正電阻；沒給就是 20 °C */
  tw?: number;
}
export interface StepperOut {
  state: StepperState;
  /** 馬達軸扭矩（N·m） */
  torque: number;
  /** 從電源抽的平均電流（A），回生時為負 */
  current: number;
  /** 繞組銅損（W），送進馬達的 Heat 節點 */
  heat: number;
  /** 驅動器導通損（W），送進驅動器的 Heat 節點 */
  heatDriver: number;
  /** 相電流（A，這段時間結束時） */
  ia: number; ib: number;
  /** 這段時間新增的失步（全步） */
  slipped: number;
}

export const rotorTeeth = (p: StepperParams) => p.steps / 4;
export const stepAngle = (p: StepperParams) => (2 * Math.PI) / p.steps;
/** 每安培的扭矩常數（N·m/A），由保持轉矩反推 */
export const km = (p: StepperParams) => p.holding / (Math.SQRT2 * p.rated);

export const stepperInit = (theta = 0): StepperState => ({ ia: 0, ib: 0, pos: 0, theta0: theta, lost: 0 });

/** 命令的電氣角（rad） */
function phase(p: StepperParams, pos: number) {
  // 全步模式（細分 1）用兩相激磁：電氣角在 45°、135°…，每相 ±I
  return p.microsteps === 1 ? (pos + 0.5) * (Math.PI / 2) : (pos * Math.PI) / 2 / p.microsteps;
}
function targets(p: StepperParams, pos: number): [number, number] {
  const ph = phase(p, pos);
  // 全步：DRV8825／A4988 走相位表的 45° 那一格，每相 cos 45° × I（Pololu「about 70%」）；電流向量大小和細分一樣是 I
  if (p.microsteps === 1) return [(p.I / Math.SQRT2) * Math.sign(Math.cos(ph)), (p.I / Math.SQRT2) * Math.sign(Math.sin(ph))];
  return [p.I * Math.cos(ph), p.I * Math.sin(ph)];
}
/** 命令位置對應的轉子機械角 */
export const commanded = (p: StepperParams, s: StepperState) => s.theta0 + (phase(p, s.pos) - phase(p, 0)) / rotorTeeth(p);

/** 模型一定要的數值都是有限正數；料件工坊的自訂零件缺值時，馬達不出力（不拿假設值補） */
export const stepperUsable = (p: StepperParams) => [p.steps, p.R, p.L, p.rated, p.holding, p.J, p.I, p.microsteps].every((x) => Number.isFinite(x) && x > 0);
export function step(p: StepperParams, s: StepperState, u: StepperInput, dt: number): StepperOut {
  if (!stepperUsable(p)) return { state: s, torque: 0, current: 0, heat: 0, heatDriver: 0, ia: 0, ib: 0, slipped: 0 };
  const Nr = rotorTeeth(p), k = km(p), vs = u.vs ?? p.Vs, R = p.R * (1 + ALPHA_CU * ((u.tw ?? 20) - 20));
  // 子步長：電氣時間常數的 1/20，且不超過 20 µs
  const n = Math.max(1, Math.ceil(dt / Math.min(2e-5, p.L / R / 20))), h = dt / n, a = Math.exp((-h * R) / p.L);
  let { ia, ib } = s, Pin = 0, Pcu = 0;
  for (let i = 0; i < n; i++) {
    const pos = s.pos + Math.trunc((u.pulses * (i + 1)) / n), th = u.theta + u.omega * h * (i + 0.5);
    const ea = -k * u.omega * Math.sin(Nr * th), eb = k * u.omega * Math.cos(Nr * th);
    const [ta, tb] = u.enable ? targets(p, pos) : [0, 0];
    // 剛好在 h 內追到目標所需的平均電壓，再夾在 ±Vs
    const volt = (cur: number, tgt: number, e: number) => {
      if (!u.enable && cur === 0) return null; // 關斷且電流已歸零：線圈開路
      return Math.max(-vs, Math.min(vs, (R * (tgt - cur * a)) / (1 - a) + e));
    };
    const upd = (cur: number, v: number | null, e: number) => {
      if (v === null) return 0;
      const inf = (v - e) / R, next = inf + (cur - inf) * a;
      // 關斷時電流經二極體回流到零為止，不反向
      return !u.enable && Math.sign(next) !== Math.sign(cur) ? 0 : next;
    };
    const va = volt(ia, ta, ea), vb = volt(ib, tb, eb);
    const na = upd(ia, va, ea), nb = upd(ib, vb, eb);
    Pin += ((va ?? 0) * (ia + na)) / 2 + ((vb ?? 0) * (ib + nb)) / 2;
    Pcu += (ia * ia + na * na) / 2 + (ib * ib + nb * nb) / 2;
    ia = na; ib = nb;
  }
  Pin /= n; Pcu /= n;
  const th = u.theta, torque = k * (-ia * Math.sin(Nr * th) + ib * Math.cos(Nr * th)) - p.detent * Math.sin(4 * Nr * th) - (p.B ?? 0) * u.omega;
  const next: StepperState = { ...s, ia, ib, pos: s.pos + u.pulses };
  // 失步：轉子與命令差超過半個電氣週期，記一次滑掉 4 個全步，並把參考點移過去
  const period = (2 * Math.PI) / Nr, lag = commanded(p, next) - th, slips = Math.round(lag / period);
  if (slips !== 0) { next.theta0 -= slips * period; next.lost += 4 * slips; }
  const rds = p.rds ?? 0;
  return {
    state: next, torque, ia, ib, slipped: 4 * slips,
    current: (Pin + rds * Pcu) / vs + (p.quiescent ?? 0), heat: R * Pcu, heatDriver: rds * Pcu,
  };
}

// ── 解析估計（給型錄曲線與測試用）
/** 靜態保持轉矩：細分模式時電流向量大小 = I；全步兩相激磁 = √2·I */
export const holdingAt = (p: StepperParams) => km(p) * p.I;

/**
 * 拉出轉矩（N·m）的 dq 解析估計：把馬達當成 N_r 對極的永磁同步機，
 * 在電流上限 I 與電壓上限 V 下，負載角自由時能出的最大 q 軸電流：
 *   i_q,max = (V·Z − R·k_m·ω) / Z²，Z = √(R² + (N_r·ω·L)²)；扭矩 = k_m·min(I, i_q,max) − B·ω
 * V 用每相方波的基本波 4Vs/π（上限，H 橋完全飽和）或 Vs（下限）。
 */
export function pullOut(p: StepperParams, fullStepRate: number, bound: 'upper' | 'lower' = 'upper') {
  const w = fullStepRate * stepAngle(p), we = rotorTeeth(p) * w, Z = Math.hypot(p.R, we * p.L), k = km(p);
  const V = bound === 'upper' ? (4 * p.Vs) / Math.PI : p.Vs, iq = (V * Z - p.R * k * w) / (Z * Z);
  const amp = p.I;
  return Math.max(0, k * Math.min(amp, iq) - (p.B ?? 0) * w);
}

/** 把轉子動力學也一起積分（給曲線與測試）：固定方向的負載扭矩 load（反抗正轉）、外加慣量 Jload */
export function spin(p: StepperParams, o: { rate: (t: number) => number; load: number | ((t: number) => number); Jload?: number; time: number; dt?: number }) {
  const dt = o.dt ?? 5e-4, J = p.J + (o.Jload ?? 0);
  let s = stepperInit(), th = 0, w = 0, acc = 0, t = 0, maxLag = 0;
  while (t < o.time) {
    acc += o.rate(t) * p.microsteps * dt;
    const pulses = Math.trunc(acc); acc -= pulses;
    const r = step(p, s, { pulses, enable: true, theta: th, omega: w }, dt);
    s = r.state;
    // 負載：固定方向的扭矩（像吊重物或測功機），永遠反抗正轉
    const L = typeof o.load === 'function' ? o.load(t) : o.load;
    w += ((r.torque - L) / J) * dt; th += w * dt; t += dt;
    maxLag = Math.max(maxLag, Math.abs(commanded(p, s) - th));
  }
  return { state: s, theta: th, omega: w, lost: s.lost, maxLag };
}

/** 從型錄 spec 組參數（馬達＋驅動器兩個零件的 spec）；I 沒給就用額定 */
export function stepperFromSpec(motor: Record<string, number>, driver: Record<string, number>, o: { Vs: number; I?: number; microsteps: number }): StepperParams {
  // 照設定電流跑：超過「不加散熱上限」會不會過熱關斷由驅動板升溫模型決定；只有檢流電阻決定的絕對上限（加散熱後）會擋住
  const I = Math.min(o.I ?? motor.rated, driver.maxCurrentCooled ?? driver.maxCurrent ?? Infinity);
  return {
    steps: motor.steps, R: motor.resistance, L: motor.inductance, rated: motor.rated, holding: motor.holding, detent: motor.detent ?? 0, J: motor.rotorInertia, B: motor.viscous ?? 0,
    Vs: o.Vs, I, microsteps: o.microsteps, rds: driver.rds ?? 0, quiescent: driver.quiescent ?? 0,
  };
}
