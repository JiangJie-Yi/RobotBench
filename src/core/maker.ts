/** 用程式組機器人文件：範例、舊檔轉換、測試都用它 */
import { emptyDoc, framePose, placeAll, resolve, TYPES, type At, type Doc, type Link, type PartInst, type Placed, type Resolved } from './doc.ts';
import { ID, inv, mul, type Pose, type Quat, type Vec3 } from './math.ts';

export interface AddOptions extends Partial<Pick<PartInst, 'name' | 'design' | 'over' | 'material' | 'fixed' | 'poly' | 'features'>> {
  /** 接到哪裡；不給就是最上層 */
  on?: [string, string];
  /** 世界座標位置 */
  world?: Pose;
  /** 相對接點的位置；都不給就讓預設接觸面貼上去 */
  local?: Pose;
}
type Omitted<T> = T extends unknown ? Omit<T, 'id'> : never;
/** 把零件的接觸面貼到接點上，turn 是繞接點法線轉的角度 */
export const snap = (mate: Pose, turn = 0, shift: Vec3 = [0, 0, 0]): Pose => mul({ pos: shift, rot: [Math.cos(turn / 2), 0, 0, Math.sin(turn / 2)] }, inv(mate));
export const pose = (x: number, y: number, z: number, rot: Quat = ID): Pose => ({ pos: [x, y, z], rot });

export class Maker {
  readonly doc: Doc;
  private readonly R = new Map<string, Resolved>();
  private P = new Map<string, Placed>();
  constructor(name: string) { this.doc = emptyDoc(name); }
  add(id: string, type: string, o: AddOptions = {}) {
    const { on, world, local, ...rest } = o;
    const part: PartInst = { id, type, name: TYPES[type].name, pos: [0, 0, 0], rot: ID, parent: on ? { part: on[0], frame: on[1] } : null, ...rest };
    const r = resolve(part, this.doc.meshes);
    if (on && !(on[1] in this.R.get(on[0])!.frames)) throw new Error(`${on[0]} 沒有接點 ${on[1]}`);
    const up = on ? this.frame({ part: on[0], frame: on[1] }) : pose(0, 0, 0);
    const p = world ? mul(inv(up), world) : local ?? snap(r.mate);
    Object.assign(part, { pos: p.pos, rot: p.rot });
    this.doc.parts.push(part);
    this.R.set(id, r);
    this.P = placeAll(this.doc, this.R, {});
    return id;
  }
  frame(a: At): Pose { return framePose(this.R.get(a.part)!, this.P.get(a.part)!, a.frame); }
  link(l: Omitted<Link>) { this.doc.links.push({ ...l, id: `l${this.doc.links.length + 1}` } as Link); }
  wire(...w: [string, string][]) { this.doc.wires.push(...w); }
}
