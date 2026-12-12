import { DEG } from '../core/math.ts';
/** 內部一律 SI；這裡決定畫面用什麼單位 */
export interface Unit { unit: string; k: number }
export function shown(unit: string, sample = 1): Unit {
  if (unit === 'rad/s') return { unit: 'rpm', k: 30 / Math.PI };
  if (unit === 'rad' || unit === '°r') return { unit: '°', k: 1 / DEG };
  if (unit === 'm' || unit === 'mm') return { unit: 'mm', k: 1000 };
  if (unit === '°') return { unit: '°', k: 1 / DEG };
  if (unit === '%') return { unit: '%', k: 100 };
  if (unit === 'kg' && Math.abs(sample) < 1) return { unit: 'g', k: 1000 };
  if (unit === 'kg·m²') return { unit: 'g·cm²', k: 1e7 };
  return { unit, k: 1 };
}
export const num = (v: number) => (v === 0 ? '0' : Math.abs(v) >= 1e6 || Math.abs(v) < 1e-3 ? v.toExponential(2) : String(+v.toPrecision(Math.abs(v) >= 1000 ? 5 : 4)));
export const kg = (m: number) => (m < 1 ? `${num(m * 1000)} g` : `${num(m)} kg`);
export const mmOf = (v: number) => (Math.abs(v) >= 1 ? `${num(v)} m` : `${+(v * 1000).toFixed(1)} mm`);
