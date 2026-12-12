/**
 * 彈簧與阻尼：壓縮、拉伸、扭轉彈簧，以及線性阻尼器。純函式，不碰 sim.ts。
 *
 * 符號：直線彈簧的輸入是兩端距離 L（m）與伸長速度 v = dL/dt（m/s）；
 * 輸出 force 是「把兩端推開」為正（壓縮彈簧被壓時為正，拉伸彈簧被拉時為負）。
 * 扭轉彈簧輸入角度 θ（rad，從自由位置算起）與角速度，輸出 torque 與 θ 反向為正回復。
 *
 * 公式來源（教科書，C 級推算時引用）：
 * - 螺旋彈簧剛性 k = G d⁴ / (8 D³ Na)，D 為平均直徑（Shigley's Mechanical Engineering Design, 10th ed. 式 10-9）
 * - 剪應力 τ = K_W · 8 F D / (π d³)，Wahl 係數 K_W = (4C − 1)/(4C − 4) + 0.615/C，C = D/d（同書式 10-5）
 * - 扭轉彈簧每弧度剛性 k = E d⁴ / (64 D Na)（同書式 10-51 的理想值，不含腳長）
 */

export type SpringKind = 'compression' | 'extension' | 'torsion';

export interface SpringParams {
  kind: SpringKind;
  /** 直線：N/m；扭轉：N·m/rad */
  rate: number;
  /** 自由長（m）；扭轉彈簧為自由角度 0 */
  free: number;
  /** 壓縮彈簧密著長（m），超過就當作硬止擋；拉伸、扭轉不用 */
  solid?: number;
  /** 拉伸彈簧初拉力（N） */
  initial?: number;
  /** 最大允許變形（m 或 rad）；超過記為過載，但仍照線性算 */
  maxDeflection?: number;
  /** 內部阻尼（N·s/m 或 N·m·s/rad），預設 0 */
  damping?: number;
}

export interface SpringState {
  /** 曾經超過最大變形或壓到密著 */
  overloaded: boolean;
  /** 最大變形量 */
  peak: number;
}
export interface SpringInput {
  /** 兩端距離（m）或扭轉角（rad） */
  x: number;
  /** 變化速度 */
  v: number;
}
export interface SpringOut {
  state: SpringState;
  /** 直線彈簧的力（N，推開兩端為正） */
  force: number;
  /** 扭轉彈簧的扭矩（N·m，與角度反向） */
  torque: number;
  /** 彈簧沒有電流 */
  current: 0;
  /** 阻尼消耗成熱（W） */
  heat: number;
  /** 目前變形量（壓縮為正、拉伸為正、扭轉取絕對值） */
  deflection: number;
  /** 壓到密著，接觸變成硬止擋 */
  solid: boolean;
}

export const springInit = (): SpringState => ({ overloaded: false, peak: 0 });

/** 密著後的止擋剛性：彈簧剛性的倍數，只為了不讓數值穿透 */
export const SOLID_FACTOR = 1000;

/** 彈簧力（不含阻尼），供解析檢查與 step 共用 */
export function springForce(p: SpringParams, x: number) {
  if (p.kind === 'torsion') return { force: 0, torque: -p.rate * x, deflection: Math.abs(x), solid: false };
  if (p.kind === 'compression') {
    const defl = p.free - x;
    if (defl <= 0) return { force: 0, torque: 0, deflection: 0, solid: false }; // 沒有固定兩端，壓縮彈簧不能拉
    const solid = p.solid !== undefined && x < p.solid;
    const f = p.rate * defl + (solid ? SOLID_FACTOR * p.rate * (p.solid! - x) : 0);
    return { force: f, torque: 0, deflection: defl, solid };
  }
  // 拉伸彈簧：L ≤ 自由長時線圈靠在一起，掛鉤不能推，力為 0
  const ext = x - p.free;
  if (ext <= 0) return { force: 0, torque: 0, deflection: 0, solid: false };
  return { force: -((p.initial ?? 0) + p.rate * ext), torque: 0, deflection: ext, solid: false };
}

export function step(p: SpringParams, s: SpringState, u: SpringInput, _dt: number): SpringOut {
  const f = springForce(p, u.x), c = p.damping ?? 0;
  // 阻尼只在彈簧受力（接觸或拉緊）時作用；扭轉彈簧一直作用
  const engaged = p.kind === 'torsion' || f.deflection > 0;
  const damp = engaged ? c * u.v : 0;
  const force = p.kind === 'torsion' ? 0 : f.force - damp;
  const torque = p.kind === 'torsion' ? f.torque - damp : 0;
  const over = (p.maxDeflection !== undefined && f.deflection > p.maxDeflection) || f.solid;
  return {
    state: { overloaded: s.overloaded || over, peak: Math.max(s.peak, f.deflection) },
    force, torque, current: 0, heat: engaged ? c * u.v * u.v : 0, deflection: f.deflection, solid: f.solid,
  };
}

// ── 由幾何推算（型錄沒給時用；結果要標 C）
/** 壓縮／拉伸螺旋彈簧剛性 N/m：G（Pa）、線徑 d、平均直徑 D（m）、有效圈數 Na */
export const helicalRate = (G: number, d: number, D: number, Na: number) => (G * d ** 4) / (8 * D ** 3 * Na);
/** 扭轉彈簧每弧度剛性 N·m/rad：E（Pa） */
export const torsionRate = (E: number, d: number, D: number, Na: number) => (E * d ** 4) / (64 * D * Na);
/** Wahl 修正後的剪應力（Pa） */
export function shearStress(F: number, d: number, D: number) {
  const C = D / d, kw = (4 * C - 1) / (4 * C - 4) + 0.615 / C;
  return (kw * 8 * F * D) / (Math.PI * d ** 3);
}

// ── 阻尼器（獨立零件）
export interface DamperParams {
  /** 黏滯係數 N·s/m */
  c: number;
  /** 庫侖摩擦（N），密封件 */
  coulomb?: number;
  /** 速度很小時摩擦的平滑寬度（m/s） */
  vEps?: number;
}
export function damper(p: DamperParams, v: number) {
  const eps = p.vEps ?? 1e-3, fc = (p.coulomb ?? 0) * Math.tanh(v / eps), force = -(p.c * v + fc);
  return { force, current: 0 as const, heat: -force * v };
}

/** 從型錄的 spec（Record<string, number>）組模型參數；鍵名見 parts/actuators2.ts */
export function springFromSpec(kind: SpringKind, s: Record<string, number>): SpringParams {
  if (kind === 'torsion') return { kind, rate: s.rate, free: 0, maxDeflection: s.maxAngle, damping: s.damping ?? 0 };
  if (kind === 'compression') return { kind, rate: s.rate, free: s.free, solid: s.solid, maxDeflection: s.free - (s.minLength ?? s.solid), damping: s.damping ?? 0 };
  return { kind, rate: s.rate, free: s.free, initial: s.initial, maxDeflection: s.maxExtension, damping: s.damping ?? 0 };
}
