/** 引擎曲線。轉速 rad/s、扭力 N·m、油耗 g/s */
import { lerpTable } from './math.ts';
import { FUEL_GPS, FUEL_SPEED, FUEL_TORQUE } from './toyotaFuel.ts';

export interface EngineCurve {
  /** 全油門淨扭力（已扣掉阻力） */
  full(w: number): number;
  /** 閉油門時的阻力，正值 */
  drag(w: number): number;
  /** 油耗，給淨扭力 */
  fuel(w: number, torque: number): number;
}
const RPM = Math.PI / 30;

/** 美國 EPA ALPHA 文件（網址見零件型錄），2026-12-11 取得；900 rpm／170 N·m 是 EPA 補的點 */
const T_W = [0, 94.24778, 166.79372, 209.23546, 245.3809, 261.93785, 289.76595, 340.05864, 417.71304, 444.06423, 528.01493, 656.03975, 689.85323, 724.34589, 793.33121];
const T_T = [0, 170, 210.0718, 215.88718, 232.97436, 237.30598, 239.41197, 233.69231, 249.12821, 250.6359, 249.77436, 229.69573, 220.87692, 189.32308, 0];
/** EPA 通用閉油門曲線按 2.5 L 縮放 */
const D_W = [0, 68.821823, 85.042913, 109.95574, 208.49703, 314.99702, 425.58108, 476.99848, 793.33121];
const D_T = [8.1304899, 22.401515, 25.765152, 27.363636, 30.636364, 36.348485, 43.727273, 47.55303, 71.09005];

function fuelMap(w: number, torque: number) {
  const row = Math.max(0, Math.min(FUEL_TORQUE.length - 1.001, (torque - FUEL_TORQUE[0]) / 10)), i = Math.floor(row), f = row - i;
  return Math.max(0, lerpTable(FUEL_SPEED, FUEL_GPS[i], w) * (1 - f) + lerpTable(FUEL_SPEED, FUEL_GPS[i + 1], w) * f);
}

// GX200：2000–3600 rpm 由 Honda 公開曲線圖讀出；2000 以下外插，3600 以上是調速器切斷（假設 3850 歸零）
const G_W = [0, 600, 1200, 2000, 2500, 3000, 3600, 3850].map((r) => r * RPM);
const G_T = [0, 6, 10.5, 12.15, 12.4, 12.05, 10.85, 0];
const gxDrag = (w: number) => lerpTable(D_W, D_T, w) * (0.196 / 2.5);
/** 用原廠一個油耗點校正：額定功率 3.7 kW／3600 rpm 時 1.7 L/h */
const GX_RATED = 3600 * RPM, GX_K = ((1.7 * 740.1) / 3600) / ((3700 / GX_RATED + gxDrag(GX_RATED)) * GX_RATED);

export const CURVES: Record<string, EngineCurve> = {
  toyota25: { full: (w) => lerpTable(T_W, T_T, w), drag: (w) => lerpTable(D_W, D_T, w), fuel: fuelMap },
  gx200: { full: (w) => lerpTable(G_W, G_T, w), drag: gxDrag, fuel: (w, t) => Math.max(0, GX_K * (t + gxDrag(w)) * w) },
};
