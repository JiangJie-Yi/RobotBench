/** 加工板：自由外形板加上孔、槽、凹槽、倒角、圓角。幾何在 ../features.ts */
import { at } from '../math.ts';
import { decor, type Shape } from '../shapes.ts';
import { FACE, type Context, type Field, type Frames, type PartType } from '../types.ts';
import { machine, machinedKey, machinedShapes, type Feature } from '../features.ts';
import { mm } from '../types.ts';

/**
 * 主工作階段把特徵清單接進來之前，Context 沒有 features；沒有就當作沒加工。
 * 接法見 notes/handoff/features.md。
 */
export type FeaturedContext = Context & { features?: readonly Feature[] };

const fill: Field = { label: '填充率', unit: '%', value: 1, min: 0.05, max: 1 };
const seg: Field = { label: '圓弧分段', unit: '', value: 16, min: 8, max: 48, int: true, options: [[8, '8 段（碰撞塊最少）'], [12, '12 段'], [16, '16 段'], [24, '24 段'], [32, '32 段（最圓）']] };
const steps: Field = { label: '上下緣倒角分層', unit: '', value: 3, min: 1, max: 8, int: true };

export const FEATURED: Record<string, PartType> = {
  machined: {
    name: '加工板', group: '結構', spec: {}, material: 'al', shape: 'poly',
    desc: '自己畫輪廓的平板，可以開孔、開長槽、挖凹槽或窗口、角落倒角或圓角、上下緣倒角、孔口沉頭。',
    limits: '孔和槽不能互相交疊，也不能碰到板邊（要開口的缺口請直接畫在輪廓上）。圓用等面積多邊形，體積準確；上下緣倒角、圓角與沉頭用階梯近似。碰撞形狀就是重量計算用的那些凸塊，孔是空的。',
    design: { h: mm('厚', 3, 0.5, 1000), seg, steps, fill },
    build: (c) => {
      const { d: p, poly, look, meshes } = c, features = c.features ?? [];
      const opt = { seg: p.seg, steps: p.steps }, m = machine(poly, p.h, features, opt);
      // 主工作階段若把顯示網格放進 doc.meshes，就用它畫；否則直接畫凸塊
      const key = machinedKey(poly, p.h, features, opt), pretty = !!meshes[key];
      const shapes: Shape[] = machinedShapes(m, look, { visible: !pretty });
      if (pretty) shapes.push(decor({ kind: 'mesh', mesh: key, scale: 1, pos: [0, 0, 0], rot: [1, 0, 0, 0], look, solid: false, visible: true, weight: 0, moving: false }));
      const cx = m.outline.reduce((s, q) => s + q[0], 0) / m.outline.length, cy = m.outline.reduce((s, q) => s + q[1], 0) / m.outline.length;
      const frames: Frames = { top: { label: '上面', ...at(cx, cy, p.h / 2) }, bottom: { label: '下面', ...at(cx, cy, -p.h / 2, FACE.bottom) } };
      // 每個貫穿的孔與槽各給一組接點，方便鎖螺絲、穿軸
      m.used.forEach((i) => {
        const f = features[i];
        if ((f.kind === 'hole' || f.kind === 'slot') && ('through' in f || f.depth >= p.h)) {
          frames[`hole${i}`] = { label: `孔 ${i + 1} 上緣`, ...at(f.at[0], f.at[1], p.h / 2) };
          frames[`hole${i}b`] = { label: `孔 ${i + 1} 下緣`, ...at(f.at[0], f.at[1], -p.h / 2, FACE.bottom) };
        }
      });
      return { shapes, frames, mate: at(cx, cy, -p.h / 2) };
    },
  },
};
