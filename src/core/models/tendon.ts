/**
 * 線繩／肌腱：彈性、繞過滑輪或包覆管的摩擦（絞盤公式）、只能拉不能推。純函式。
 *
 * 一條線從「致動器端」經過滑輪（總包角 θ）到「負載端」。
 * - 彈性：張力 = EA · 伸長量 / 原長，加上材料阻尼；鬆弛（伸長量 ≤ 0）時張力為 0。
 * - 絞盤公式（Euler–Eytelwein）：線在滑輪上滑動時 T_緊 / T_鬆 = e^(μθ)。
 *   線往致動器方向滑（致動器在拉）→ 負載端張力 = 致動器端 × e^(−μθ)；反方向滑則相反。
 *   靜止時兩端可在 e^(±μθ) 之間任何值；這裡用 tanh(速度/vEps) 平滑過渡，靜止時兩端相同。
 * - 伸長量用平均張力對應：致動器端與負載端張力的平均 = EA · 應變（摩擦沿線分布的一階近似）。
 *
 * 適用：鋼索、Dyneema 線、Bowden 線（包覆管的總彎角當作 θ）。
 * 不算：潛變、滑輪本身的軸承摩擦與慣量、線的質量、彎曲疲勞。
 */

export interface TendonParams {
  /** 軸向剛性 E·A（N） */
  EA: number;
  /** 不受力時的長度（m） */
  rest: number;
  /** 材料阻尼（N·s/m，乘上伸長速度） */
  damping?: number;
  /** 線對滑輪或包覆管的摩擦係數 */
  mu: number;
  /** 總包角（rad） */
  wrap: number;
  /** 最小斷裂強度（N） */
  breaking: number;
  /** 平滑滑動方向的速度尺度（m/s） */
  vEps?: number;
}
export interface TendonState { broken: boolean; peak: number; slack: boolean }
export interface TendonInput {
  /** 目前路徑長（m），由兩端與滑輪幾何算出 */
  length: number;
  /** 路徑長變化率（m/s），正為伸長 */
  lengthRate: number;
  /** 線相對滑輪的滑動速度（m/s），正＝往致動器方向（致動器收線）。沒有給就用 −lengthRate */
  slide?: number;
}
export interface TendonOut {
  state: TendonState;
  /** 致動器端張力（N，≥ 0） */
  force: number;
  /** 負載端張力（N，≥ 0） */
  forceLoad: number;
  current: 0;
  /** 滑輪摩擦與材料阻尼的發熱（W） */
  heat: number;
}

export const tendonInit = (): TendonState => ({ broken: false, peak: 0, slack: true });

/** 絞盤公式：緊邊 ÷ 鬆邊 */
export const capstan = (mu: number, wrap: number) => Math.exp(mu * wrap);

export function step(p: TendonParams, s: TendonState, u: TendonInput, _dt: number): TendonOut {
  if (s.broken) return { state: s, force: 0, forceLoad: 0, current: 0, heat: 0 };
  const stretch = u.length - p.rest;
  if (stretch <= 0) return { state: { ...s, slack: true }, force: 0, forceLoad: 0, current: 0, heat: 0 };
  // 平均張力：彈性 + 阻尼，但不能變成推力
  const mean = Math.max(0, (p.EA * stretch) / p.rest + (p.damping ?? 0) * u.lengthRate);
  const slide = u.slide ?? -u.lengthRate, dir = Math.tanh(slide / (p.vEps ?? 1e-3));
  // 致動器端 = 2·mean / (1 + e^(−dir·μθ))，負載端 = 致動器端 · e^(−dir·μθ)
  const r = Math.exp(-dir * p.mu * p.wrap), force = (2 * mean) / (1 + r), forceLoad = force * r;
  const broken = Math.max(force, forceLoad) > p.breaking;
  const heat = Math.abs(force - forceLoad) * Math.abs(slide) + (p.damping ?? 0) * u.lengthRate * u.lengthRate;
  return { state: { broken, peak: Math.max(s.peak, force, forceLoad), slack: false }, force: broken ? 0 : force, forceLoad: broken ? 0 : forceLoad, current: 0, heat };
}

/** 從型錄 spec 組參數；長度、包角由組裝決定 */
export function tendonFromSpec(s: Record<string, number>, rest: number, wrap: number): TendonParams {
  return { EA: s.EA, rest, damping: s.damping ?? 0, mu: s.mu, wrap, breaking: s.breaking };
}
