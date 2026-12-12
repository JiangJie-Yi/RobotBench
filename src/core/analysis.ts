import { resolveAll, type Doc } from './doc.ts';
import { makeRng, type Param } from './param.ts';
import type { TrialResult } from './run.ts';

function ranks(a: number[]) {
  const order = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]), r: number[] = [];
  // 同分取平均名次
  for (let i = 0; i < order.length;) { let j = i; while (j < order.length && order[j][0] === order[i][0]) j++; for (let k = i; k < j; k++) r[order[k][1]] = (i + j - 1) / 2; i = j; }
  return r;
}
export interface Influence { part: string; param: Param; corr: number }
/**
 * 各數值與「表現多差」的等級相關係數，用來決定先花錢測哪個。
 * 數值很多時純屬巧合的相關也不小，門檻依比較的數量提高。
 */
export function sensitivity(doc: Doc, results: readonly TrialResult[]): { noise: number; items: Influence[] } {
  const n = results.length;
  if (n < 20) return { noise: 1, items: [] };
  const y = ranks(results.map((r) => (r.ok ? r.maxTiltDeg : 1000 - (r.failedAt ?? 0)))), draws = results.map((r) => resolveAll(doc, makeRng(r.seed))), mean = (n - 1) / 2;
  const keys = [...draws[0]].flatMap(([id, r]) => Object.entries(r.params).filter(([, p]) => p.tol).map(([k, param]) => ({ id, k, param, part: r.part.name })));
  const noise = Math.sqrt(2 * Math.log(Math.max(50, keys.length * 10))) / Math.sqrt(n - 1);
  const items = keys.map(({ id, k, param, part }) => {
    const x = ranks(draws.map((d) => d.get(id)!.s[k]));
    let xy = 0, xx = 0, yy = 0;
    for (let i = 0; i < n; i++) { xy += (x[i] - mean) * (y[i] - mean); xx += (x[i] - mean) ** 2; yy += (y[i] - mean) ** 2; }
    return { part, param, corr: xx && yy ? xy / Math.sqrt(xx * yy) : 0 };
  });
  return { noise, items: items.filter((i) => Math.abs(i.corr) > noise).sort((a, b) => Math.abs(b.corr) - Math.abs(a.corr)) };
}
export const percentile = (a: readonly number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
