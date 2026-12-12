import { on, type Param } from './param.ts';

export interface Material { name: string; look: string; density: Param; friction: Param }
const { b, c, d } = on('2026-12-11');
const BOX = 'https://www.engineeringtoolbox.com/density-solids-d_1265.html';
const mu = (v: number): Param => d('對地面的摩擦係數', v, '', { tol: { rel: 0.4 }, critical: true });
const rho = (v: number, source = BOX, x = {}): Param => c('密度', v, 'kg/m³', source, { tol: { rel: 0.05 }, ...x });

export const MATERIALS: Record<string, Material> = {
  al: { name: '鋁 6061', look: 'alu', density: rho(2700), friction: mu(0.4) },
  steel: { name: '鋼', look: 'steel', density: rho(7850, 'EN 1993-1-1 設計值，引自 https://civils.ai/blog/steel-design-property-tables/'), friction: mu(0.4) },
  brass: { name: '黃銅', look: 'brass', density: d('密度', 8500, 'kg/m³'), friction: mu(0.4) },
  pla: { name: 'PLA 列印', look: 'printed', density: b('密度', 1240, 'kg/m³', 'Prusa PLA 技術資料表，ISO 1183（https://cdn.shopify.com/s/files/1/1745/6181/files/PRUSA_PLA_TechSheet_ENG.pdf）', { note: '實心材料；用填充率換算列印件' }), friction: mu(0.4) },
  abs: { name: 'ABS', look: 'black', density: rho(1060), friction: mu(0.4) },
  nylon: { name: '尼龍 6', look: 'white', density: rho(1145, BOX + '（1120–1170 取中間值）'), friction: mu(0.3) },
  acrylic: { name: '壓克力', look: 'plate', density: rho(1190, BOX, { tol: { rel: 0.08 }, note: '公差含板厚誤差' }), friction: mu(0.4) },
  plywood: { name: '合板', look: 'tan', density: rho(540, BOX, { note: '依木種差異很大', tol: { rel: 0.2 } }), friction: mu(0.4) },
  carbon: { name: '碳纖維', look: 'chip', density: d('密度', 1600, 'kg/m³', { tol: { rel: 0.1 } }), friction: mu(0.3) },
  rubber: { name: '橡膠', look: 'black', density: rho(1100, BOX + '（軟質橡膠）'), friction: d('對地面的摩擦係數', 0.8, '', { tol: { range: [0.5, 1.1] }, critical: true }) },
};
