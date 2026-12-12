/** 舊版存檔（固定 18 個零件的平衡車）轉成新文件 */
import { carDoc, CAR_WIRES, OLD_PARTS, OLD_PLACE, PLACED, type OldBuild, type PlacedId, type Placement } from '../examples/car.ts';
import { sanitizeDoc, type Doc, type Wire } from './doc.ts';

export function migrateV1(robot: string | null, code: string | null): Doc | null {
  if (!robot && !code) return null;
  let r: { build?: { deck?: number; place?: Partial<Record<PlacedId, Placement>> }; installed?: string[]; wires?: Wire[] } = {};
  try { r = JSON.parse(robot ?? '{}') ?? {}; } catch { /* 壞掉的存檔就只救程式 */ }
  const ok = (p: Placement | undefined): p is Placement => !!p && [0, 1, 2].includes(p.level) && [0, 1, 2, 3].includes(p.turn) && Math.abs(p.x) < 0.2 && Math.abs(p.y) < 0.2;
  const place = Object.fromEntries((Object.keys(PLACED) as PlacedId[]).map((id) => { const p = r.build?.place?.[id]; return [id, ok(p) ? p : OLD_PLACE[id]]; })) as OldBuild['place'];
  const deck = typeof r.build?.deck === 'number' && r.build.deck >= 0.02 && r.build.deck <= 0.2 ? r.build.deck : 0.05;
  const installed = Array.isArray(r.installed) ? r.installed : [];
  if (!installed.length && !code) return null;
  // 只改過程式、還沒裝零件的人，給他完整的車
  const d = carDoc({ deck, place }, installed.length ? installed : OLD_PARTS, installed.length ? r.wires ?? [] : CAR_WIRES, code ?? undefined);
  return sanitizeDoc({ ...d, name: '平衡車（舊版轉入）' });
}
