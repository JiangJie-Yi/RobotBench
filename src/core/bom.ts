/** 零件表、成本、數值可信度 */
import { MATERIALS } from './materials.ts';
import { ASSUME, type Param } from './param.ts';
import type { Doc, ResolvedMap } from './doc.ts';
import type { Price } from './types.ts';

export interface BomRow { key: string; name: string; model?: string; qty: number; mass: number; price: Price | null; make: boolean; parts: string[] }
export function bomRows(doc: Doc, R: ResolvedMap): BomRow[] {
  const rows = new Map<string, BomRow>();
  for (const p of doc.parts) {
    const r = R.get(p.id)!, make = r.type.price === undefined;
    const size = Object.entries(r.type.design).filter(([k, f]) => f.unit === 'mm' && k !== 'out').map(([k]) => +(r.d[k] * 1000).toFixed(2)).join('×');
    const mat = r.type.material ? MATERIALS[p.material ?? r.type.material]?.name : '', name = make ? `${r.type.name}（${[mat, size && `${size} mm`].filter(Boolean).join('，')}）` : r.type.name, key = `${p.type}|${make ? `${name}|${JSON.stringify(p.poly ?? p.mesh ?? '')}` : ''}`;
    const o = rows.get(key);
    if (o) { o.qty++; o.mass += r.mass; o.parts.push(p.id); } else rows.set(key, { key, name, model: r.type.model, qty: 1, mass: r.mass, price: r.type.price ?? null, make, parts: [p.id] });
  }
  return [...rows.values()].sort((a, b) => +a.make - +b.make || b.qty - a.qty);
}
/** 做 robots 台時，每台要多少錢；沒有報價的列出來 */
export function costPerRobot(rows: readonly BomRow[], robots: number) {
  const totals: Record<string, number> = {}, missing: string[] = [];
  for (const r of rows) {
    if (!r.price) { missing.push(r.name); continue; }
    const packs = Math.ceil((r.qty * robots) / r.price.pack), unit = r.price.tiers.reduce((u, [min, p]) => (packs >= min ? p : u), r.price.tiers[0][1]);
    totals[r.price.currency] = (totals[r.price.currency] ?? 0) + (packs * unit) / robots;
  }
  return { totals, missing };
}
export interface ParamRow { type: string; part: string; key: string; param: Param; count: number }
/** 這台機器人用到的全部數值；相同型號、相同數值合併 */
export function paramRows(R: ResolvedMap): ParamRow[] {
  const rows = new Map<string, ParamRow>();
  for (const r of R.values()) for (const [key, param] of Object.entries(r.params)) {
    const k = `${r.part.type}|${key}|${param.value}|${param.grade}|${param.source}`, o = rows.get(k);
    if (o) o.count++; else rows.set(k, { type: r.type.name, part: r.part.id, key, param, count: 1 });
  }
  return [...rows.values()];
}
/** 會影響動作或安全、還不是自己量過的數值，量產前都要補 */
export const toMeasure = (rows: readonly ParamRow[]) => rows.filter((r) => r.param.critical && r.param.grade !== 'A').sort((a, b) => b.param.grade.localeCompare(a.param.grade));
export const NOT_MODELLED = ['動作時的結構受力、疲勞、彎曲變形（模擬裡全部是剛體；強度只檢查靜止重量）', '零件之間互相加熱、外殼與散熱片（升溫只算每個零件自己）', '齒輪背隙', '共用同一個關節的兩段互相碰撞（靠關節範圍限制）', '引擎每次點火的扭力脈動、溫度與排放', '輪胎與軟材料變形', '震動、噪音、防水防塵', '電磁干擾；線路壓降只在接線檢查估算，不影響模擬裡的電壓', '安全法規認證'];
export { ASSUME };
