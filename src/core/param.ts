/**
 * 規格數值。每個都要有可信度、來源、日期。
 * A 自己實測（多顆樣品）  B 原廠規格書／產品頁  C 由 B 級數值或幾何推算  D 暫時假設
 */
export type Grade = 'A' | 'B' | 'C' | 'D';
export type Tol = { rel: number } | { range: [number, number] } | { sigma: number };
export interface Param {
  label: string;
  value: number;
  unit: string;
  grade: Grade;
  source: string;
  /** 取得或假設的日期 */
  date: string;
  /** 公差：rel = 相對 ±比例（均勻），range = 絕對上下限（均勻），sigma = 常態標準差 */
  tol?: Tol;
  /** 影響動作或安全；量產判定要求全部為 A 級 */
  critical?: boolean;
  note?: string;
}
/** 使用者換掉的數值；沒寫來源就是 D 級假設 */
export interface Override { value: number; grade: Grade; source: string; date: string }

type Extra = Partial<Pick<Param, 'tol' | 'critical' | 'note'>>;
export const ASSUME = '假設，尚無來源';
export const on = (date: string) => ({
  /** 原廠 */
  b: (label: string, value: number, unit: string, source: string, x: Extra = {}): Param => ({ label, value, unit, grade: 'B', source, date, ...x }),
  /** 推算 */
  c: (label: string, value: number, unit: string, source: string, x: Extra = {}): Param => ({ label, value, unit, grade: 'C', source, date, ...x }),
  /** 假設 */
  d: (label: string, value: number, unit: string, x: Extra = {}): Param => ({ label, value, unit, grade: 'D', source: ASSUME, date, ...x }),
});

/** 可重現的亂數（mulberry32） */
export function makeRng(seed: number) {
  let a = seed >>> 0;
  const uniform = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());
  return { uniform, normal };
}
export type Rng = ReturnType<typeof makeRng>;
export function draw(value: number, t: Tol | undefined, rng: Rng) {
  if (!t) return value;
  if ('rel' in t) return value * (1 + t.rel * (2 * rng.uniform() - 1));
  if ('range' in t) return t.range[0] + (t.range[1] - t.range[0]) * rng.uniform();
  return value + t.sigma * rng.normal();
}
