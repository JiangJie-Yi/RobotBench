import type { Doc } from '../core/doc.ts';
import { carDoc } from './car.ts';
import { armDoc } from './arm.ts';
import { humanoidDoc } from './humanoid.ts';
import { vehicleDoc } from './vehicle.ts';
export interface Example { id: string; name: string; desc: string; make(): Doc }
// 「汽油引擎車（真實電氣）」(vehicleReal.ts) 先不列：兩顆致動器插進左縱樑 16 mm、約 200 條走線穿過零件，模擬器也還驅動不了這套電氣
export const EXAMPLES: Example[] = [
  { id: 'car', name: '雙輪平衡車', desc: '兩顆直流馬達、慣性感測器，自己站穩。', make: () => carDoc() },
  { id: 'vehicle', name: '汽油引擎車', desc: '2.5 L 引擎、離合器、六速手排、差速器、避震與轉向。', make: vehicleDoc },
  { id: 'arm', name: '桌上手臂', desc: '五顆匯流排伺服，夾起木塊放到另一邊。', make: armDoc },
  { id: 'humanoid', name: '小型人形', desc: '16 顆伺服，會站、蹲、單腳站、慢慢往前走和揮手。', make: humanoidDoc },
];
