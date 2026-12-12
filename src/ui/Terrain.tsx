import { useState } from 'react';
import type { Doc } from '../core/doc.ts';
import { Maker } from '../core/maker.ts';
import { arena, ramp, steps } from '../examples/terrain.ts';
import { Num } from './fields.tsx';
import type { Change } from './Inspector.tsx';

type Kind = 'ramp' | 'steps' | 'arena';
/** 在世界上加斜坡、台階或整個場地；全部是固定在世界上的板 */
export function TerrainAdder({ doc, change, say }: { doc: Doc; change: Change; say: (s: string) => void }) {
  const [kind, setKind] = useState<Kind>('ramp'), [deg, setDeg] = useState(10), [h, setH] = useState(30), [n, setN] = useState(3), [x, setX] = useState(400);
  const taken = (prefix: string) => doc.parts.some((p) => p.id.startsWith(`${prefix}_`));
  const add = () => {
    const m = new Maker('場地');
    try {
      if (kind === 'arena') {
        if (taken('arena')) { say('已經有一個場地組合了'); return; }
        arena(m, { deg, stepHeight: h / 1000, stepCount: n });
      } else {
        let k = 1, id: string = kind;
        while (taken(id)) id = `${kind}${++k}`;
        if (kind === 'ramp') ramp(m, deg, { id, x: x / 1000 });
        else steps(m, h / 1000, n, { id, x: x / 1000 });
      }
    } catch (e) { say(e instanceof Error ? e.message : String(e)); return; }
    change((d) => ({ ...d, parts: [...d.parts, ...m.doc.parts] }), 'terrain');
    say(`加了 ${m.doc.parts.length} 塊固定在世界上的板；摩擦係數用材料表的假設值`);
  };
  return (
    <div>
      <label className="pick"><span>種類</span><select value={kind} onChange={(e) => setKind(e.target.value as Kind)}><option value="ramp">斜坡</option><option value="steps">台階</option><option value="arena">場地組合（圍牆、斜坡、台階、障礙物）</option></select></label>
      {kind !== 'steps' && <Num label="坡角" unit="°" step={1} min={1} max={45} value={deg} onChange={setDeg} />}
      {kind !== 'ramp' && <><Num label="每級高度" unit="mm" step={5} min={1} max={300} value={h} onChange={setH} /><Num label="級數" unit="" step={1} min={1} max={20} value={n} onChange={(v) => setN(Math.round(v))} /></>}
      {kind !== 'arena' && <Num label="起點在機器人前方" unit="mm" step={50} min={-5000} max={5000} value={x} onChange={setX} />}
      <small>{kind === 'arena' ? '4 × 3 m，原點在場地中央；機器人要擺在空地上，碰到會在設計檢查列出。' : '往前（+x）爬升，寬度方向置中。之後可以像一般零件一樣選取、移動或刪除。'}</small>
      <button className="wide" onClick={add}>加入</button>
    </div>
  );
}
