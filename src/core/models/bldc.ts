/**
 * 無刷馬達（三相永磁、Y 接）＋電調。純函式，不碰 sim.ts。
 *
 * 常數（SI）：Kv（rpm/V）→ Kv_rad = Kv·π/30（rad/s/V），Ke = 1/Kv_rad（V·s/rad，線間峰值反電動勢）。
 *   規格書的 Kv 一般是「每伏特直流」或「線間峰值」量到的；兩種定義在六步換相與 SVPWM 下的空載轉速都 ≈ Kv·V。
 *   規格書的「內阻」通常是兩條線之間量的（R_ll）；每相電阻 = R_ll / 2。
 *
 * 六步換相（梯形波，一般航模電調）：用直流等效
 *   L_ll·di/dt = d·Vdc − (R_ll + R_on)·i − Ke·ω，T = Ke·i，電源電流 = d·i
 *   d 是油門占空比；電調限流時降低 d，讓 |i| ≤ 限流值。假設互補 PWM（同步整流），所以 Ke·ω > d·Vdc 時電流反向＝回生煞車。
 * FOC（正弦波，ODrive 這類）：dq 模型，振幅不變轉換
 *   v_q = R·i_q + L·ω_e·i_d + λ·ω，v_d = R·i_d − L·ω_e·i_q，λ = Ke/√3，T = 1.5·λ·i_q（≈ 0.866·Ke·i_q，i 為相電流峰值）
 *   電流迴路視為理想（一個子步內追到），但電壓夾在 |v| ≤ Vdc/√3（SVPWM 線性區上限）。i_d 命令為 0（不弱磁）。
 * 損失：銅損、電調導通損、空載損失（以空載電流 I0 換成固定摩擦扭矩 Ke·I0，含鐵損與軸承，一階近似）。
 *
 * 不算：齒槽轉矩、換相漣波、弱磁、溫度造成的磁鐵減弱、電調的啟動與失步偵測、PWM 解析度。
 */
import { ALPHA_CU } from '../thermal.ts';

export type EscMode = 'sixstep' | 'foc';
export interface BldcParams {
  /** rpm/V */
  kv: number;
  /** 線間電阻（Ω，20 °C） */
  Rll: number;
  /** 線間電感（H）；沒有就當 0（電流瞬間建立） */
  Lll?: number;
  /** 空載電流（A） */
  I0: number;
  /** 極對數 */
  polePairs: number;
  /** 轉子慣量（kg·m²） */
  J: number;
  /** 電調 */
  mode: EscMode;
  /** 電調限流（A；六步換相是直流等效相電流，FOC 是相電流峰值） */
  limit: number;
  /** 電調導通電阻（Ω，電流路徑上兩顆 MOSFET 合計） */
  ron?: number;
  /** 電調能不能反轉（3D 模式或 FOC） */
  reversible: boolean;
  /** 電調待機電流（A） */
  quiescent?: number;
}
export interface BldcState { i: number; id: number; iq: number; limited: boolean }
export interface BldcInput {
  /** −1…1。六步換相：占空比；FOC：扭矩命令（相電流＝cmd × 限流） */
  cmd: number;
  /** 電源電壓（V） */
  vdc: number;
  /** 馬達軸角速度（rad/s） */
  omega: number;
  /** 繞組溫度（°C） */
  tw?: number;
}
export interface BldcOut {
  state: BldcState;
  /** 馬達軸扭矩（N·m），已扣空載損失 */
  torque: number;
  /** 電源電流（A），回生為負 */
  current: number;
  /** 馬達發熱（W）：銅損＋空載損失 */
  heat: number;
  /** 電調發熱（W） */
  heatEsc: number;
  /** 相電流大小（A） */
  phase: number;
}

export const kvRad = (kv: number) => (kv * Math.PI) / 30;
export const ke = (p: BldcParams) => 1 / kvRad(p.kv);
/** 每安培扭矩：六步換相 = Ke；FOC（相電流峰值）= (√3/2)·Ke */
export const kt = (p: BldcParams) => (p.mode === 'foc' ? (Math.sqrt(3) / 2) * ke(p) : ke(p));
export const bldcInit = (): BldcState => ({ i: 0, id: 0, iq: 0, limited: false });
const smooth = (w: number) => Math.tanh(w / 1);

/** 航模油門脈寬 → 命令：一般 1000–2000 µs ＝ 0–1；3D 模式 1500 為中點 */
export function throttle(us: number, reversible: boolean) {
  const x = reversible ? (us - 1500) / 500 : (us - 1000) / 1000;
  return Math.max(reversible ? -1 : 0, Math.min(1, x));
}

/** 模型一定要的數值都是有限正數；缺值時馬達不出力（不拿假設值補） */
export const bldcUsable = (p: BldcParams) => [p.kv, p.Rll, p.J, p.limit].every((x) => Number.isFinite(x) && x > 0) && Number.isFinite(p.I0) && p.I0 >= 0 && Number.isFinite(p.polePairs) && p.polePairs >= 1 && (p.Lll === undefined || (Number.isFinite(p.Lll) && p.Lll >= 0));
export function step(p: BldcParams, s: BldcState, u: BldcInput, dt: number): BldcOut {
  if (!bldcUsable(p)) return { state: s, torque: 0, current: 0, heat: 0, heatEsc: 0, phase: 0 };
  const K = ke(p), R = p.Rll * (1 + ALPHA_CU * ((u.tw ?? 20) - 20)), ron = p.ron ?? 0, L = p.Lll ?? 0, w = u.omega;
  const cmd = Math.max(p.reversible ? -1 : 0, Math.min(1, u.cmd));
  const loss = K * p.I0 * smooth(w), quiet = p.quiescent ?? 0;
  if (p.mode === 'sixstep') {
    const Rt = R + ron, e = K * w;
    // 想要的占空比；限流時改成剛好在限流值
    let d = cmd, limited = false;
    const iAt = (duty: number) => (L > 0 ? NaN : (duty * u.vdc - e) / Rt);
    const n = L > 0 ? Math.max(1, Math.ceil(dt / Math.min(2e-5, L / Rt / 10))) : 1, h = dt / n, a = L > 0 ? Math.exp((-h * Rt) / L) : 0;
    let i = s.i, sumI = 0, sumDI = 0, sumI2 = 0;
    for (let k = 0; k < n; k++) {
      let next = L > 0 ? (d * u.vdc - e) / Rt + (i - (d * u.vdc - e) / Rt) * a : iAt(d);
      if (Math.abs(next) > p.limit) {
        limited = true;
        const tgt = Math.sign(next) * p.limit;
        // 反解占空比：next = inf + (i − inf)·a，inf = (d·V − e)/Rt
        const inf = L > 0 ? (tgt - i * a) / (1 - a) : tgt;
        d = Math.max(-1, Math.min(1, (inf * Rt + e) / u.vdc));
        next = L > 0 ? (d * u.vdc - e) / Rt + (i - (d * u.vdc - e) / Rt) * a : (d * u.vdc - e) / Rt;
      }
      const mid = (i + next) / 2;
      sumI += mid; sumDI += d * mid; sumI2 += (i * i + next * next) / 2; i = next;
    }
    const iAvg = sumI / n, i2 = sumI2 / n;
    return {
      state: { i, id: 0, iq: 0, limited }, torque: K * iAvg - loss, current: sumDI / n + quiet,
      heat: R * i2 + Math.abs(loss * w), heatEsc: ron * i2, phase: Math.abs(i),
    };
  }
  // FOC
  const Rph = R / 2, Lph = L / 2, lam = K / Math.sqrt(3), we = p.polePairs * w, vmax = u.vdc / Math.sqrt(3);
  const want = cmd * p.limit;
  // 電流不受電壓限制時，穩態需要的電壓：v_q = R·i_q + λω，v_d = −L·ω_e·i_q；超過就把 i_q 縮到剛好在電壓圓上
  // 可達的 i_q 是二次不等式 (R·i_q + λω)² + (L·ω_e·i_q)² ≤ vmax² 的解區間；命令夾進區間內
  const A = Rph * Rph + (Lph * we) ** 2, B = 2 * Rph * lam * w, C = (lam * w) ** 2 - vmax * vmax, disc = B * B - 4 * A * C;
  let iq = want, limited = false;
  if (disc < 0) { iq = -B / (2 * A); limited = true; } // 反電動勢超過電壓圓：只能盡量貼近
  else {
    const lo = (-B - Math.sqrt(disc)) / (2 * A), hi = (-B + Math.sqrt(disc)) / (2 * A);
    if (want < lo || want > hi) { iq = Math.max(lo, Math.min(hi, want)); limited = true; }
  }
  iq = Math.max(-p.limit, Math.min(p.limit, iq));
  if (Lph > 0) {
    // 電流迴路頻寬有限：一階追蹤，時間常數 L/R（保守）
    const a = Math.exp((-dt * Rph) / Lph);
    iq = iq + (s.iq - iq) * a;
  }
  const vq = Rph * iq + lam * w, vd = -Lph * we * iq, P = 1.5 * (vq * iq + vd * 0), cu = 1.5 * Rph * iq * iq, esc = 1.5 * (ron / 2) * iq * iq;
  return {
    state: { i: 0, id: 0, iq, limited }, torque: 1.5 * lam * iq - loss, current: (P + esc) / u.vdc + quiet,
    heat: cu + Math.abs(loss * w), heatEsc: esc, phase: Math.abs(iq),
  };
}

/** 穩態空載轉速（rad/s）：Ke·ω = V − R·I0（六步換相；FOC 在電壓圓上限時相同） */
export const noLoadSpeed = (p: BldcParams, v: number) => (v - p.Rll * p.I0) / ke(p);

/** 從型錄 spec 組參數：馬達 spec（kv、resistance、inductance?、noLoadCurrent、polePairs、rotorInertia）＋電調 spec */
export function bldcFromSpec(motor: Record<string, number>, esc: Record<string, number>, mode: EscMode): BldcParams {
  return {
    kv: motor.kv, Rll: motor.resistance, Lll: motor.inductance, I0: motor.noLoadCurrent, polePairs: motor.polePairs, J: motor.rotorInertia,
    mode, limit: Math.min(esc.continuous, motor.maxCurrent ?? Infinity), ron: esc.ron ?? 0, reversible: (esc.reversible ?? 0) > 0, quiescent: esc.quiescent ?? 0,
  };
}
