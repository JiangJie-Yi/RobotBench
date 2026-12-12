import { useMemo, useRef, useState, type PointerEvent as RP } from 'react';
import { fullLabel, pinText, splitPin, wireColor, type Analysis } from '../core/circuit.ts';
import { sameWire, type Doc, type ResolvedMap, type Wire } from '../core/doc.ts';
import type { Pin } from '../core/types.ts';
import type { WireView } from './Viewport.ts';

const ROW = 25, HEAD = 32, GAP = 22, W = 168;
interface Card { id: string; x: number; y: number; w: number; h: number; left: Pin[]; right: Pin[] }
interface Spot { x: number; y: number; dir: 1 | -1 }
/** 控制板放中間，板子和感測器在旁邊，電源、馬達、引擎在最外側；兩邊高度盡量平均 */
export function layoutCards(R: ResolvedMap) {
  const devices = [...R.values()].filter((r) => r.pins.some((p) => p.role !== 'nc')), usable = (id: string) => R.get(id)!.pins.filter((p) => p.role !== 'nc');
  const inner = new Set(['imu', 'shifter', 'driver', 'busAdapter', 'regulator', 'sonar', 'switch']), esps = devices.filter((r) => r.type.device === 'esp32');
  const near = devices.filter((r) => inner.has(r.type.device ?? '')), out = devices.filter((r) => !inner.has(r.type.device ?? '') && r.type.device !== 'esp32');
  const size = (id: string) => HEAD + ROW * usable(id).length + 8, cols: { x: number; ids: string[]; h: number; side: 1 | -1 }[] = [[290, 1], [810, -1], [40, 1], [1060, -1]].map(([x, side]) => ({ x, ids: [], h: 0, side: side as 1 | -1 }));
  const fill = (list: typeof devices, a: number) => { for (const r of list) { const c = cols[a].h <= cols[a + 1].h ? cols[a] : cols[a + 1]; c.ids.push(r.part.id); c.h += size(r.part.id) + GAP; } };
  fill(near, 0); fill(out, 2);
  const cards: Card[] = [];
  let top = 20;
  for (const r of esps) { const p = r.pins.filter((x) => x.role !== 'nc'), l = p.filter((x) => x.pos[1] > 0), rr = p.filter((x) => x.pos[1] <= 0), h = HEAD + ROW * Math.max(l.length, rr.length) + 8; cards.push({ id: r.part.id, x: 548, y: top, w: 172, h, left: l, right: rr }); top += h + GAP; }
  for (const c of cols) { let y = 20; for (const id of c.ids) { const h = size(id); cards.push({ id, x: c.x, y, w: W, h, left: c.side < 0 ? usable(id) : [], right: c.side > 0 ? usable(id) : [] }); y += h + GAP; } }
  const spots = new Map<string, Spot>();
  for (const c of cards) for (const [list, dir] of [[c.left, -1], [c.right, 1]] as const) list.forEach((p, i) => spots.set(`${c.id}.${p.name}`, { x: dir > 0 ? c.x + c.w : c.x, y: c.y + HEAD + ROW * (i + 0.5), dir }));
  return { cards, spots, h: Math.max(400, top, ...cards.map((c) => c.y + c.h + 20)) };
}
const curve = (a: Spot, b: Spot) => { const k = Math.max(36, Math.min(150, Math.hypot(a.x - b.x, a.y - b.y) * 0.4)); return `M${a.x} ${a.y}C${a.x + a.dir * k} ${a.y} ${b.x + b.dir * k} ${b.y} ${b.x} ${b.y}`; };

export function Diagram({ doc, R, analysis, view, onPin, onWire }: { doc: Doc; R: ResolvedMap; analysis: Analysis; view: WireView; onPin: (t: string | null) => void; onWire: (w: Wire | null) => void }) {
  const svg = useRef<SVGSVGElement>(null), [cursor, setCursor] = useState<[number, number] | null>(null), [hover, setHover] = useState<string | null>(null), pressed = useRef<string | null>(null);
  const { cards, spots, h } = useMemo(() => layoutCards(R), [R]), focus = view.from ?? hover;
  const at = (e: RP): [number, number] => { const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.current!.getScreenCTM()!.inverse()); return [p.x, p.y]; };
  const under = (e: RP) => (document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-pin]') as SVGElement | null)?.dataset.pin;
  if (!cards.length) return <div className="diagram empty"><p>還沒有要接線的零件。到「設計」放上電池、控制板或馬達。</p></div>;
  return (
    <div className="diagram">
      <svg ref={svg} viewBox={`0 0 1268 ${h}`} style={{ aspectRatio: `1268 / ${h}` }} onPointerMove={(e) => { if (view.from) setCursor(at(e)); }}
        onPointerDown={(e) => { const t = under(e); (e.target as Element).releasePointerCapture?.(e.pointerId); pressed.current = t ?? null; if (t) { setCursor(at(e)); onPin(t); } else { onPin(null); onWire(null); } }}
        onPointerUp={(e) => { const t = under(e); if (pressed.current && t && t !== pressed.current) onPin(t); pressed.current = null; }}>
        {doc.wires.map((w) => {
          const a = spots.get(w[0]), b = spots.get(w[1]), on = !!view.picked && sameWire(view.picked, w);
          if (!a || !b) return null;
          const dim = !on && (!!view.picked || (focus !== null && !w.includes(focus)));
          return <g key={w.join()} className="wire" data-dim={dim || undefined} data-on={on || undefined} onPointerDown={(e) => { e.stopPropagation(); onWire(w); }}><path className="hit" d={curve(a, b)} /><path className="edge" d={curve(a, b)} /><path d={curve(a, b)} stroke={wireColor(R, w)} /><title>{`${fullLabel(R, w[0])} 接 ${fullLabel(R, w[1])}`}</title></g>;
        })}
        {cards.map((c) => <g key={c.id}><rect className="card" x={c.x} y={c.y} width={c.w} height={c.h} rx={5} /><text className="name" x={c.x + c.w / 2} y={c.y + 21} textAnchor="middle">{R.get(c.id)!.part.name.slice(0, 13)}</text></g>)}
        {view.from && cursor && spots.get(view.from) && <path className="rubber" d={`M${spots.get(view.from)!.x} ${spots.get(view.from)!.y}L${cursor[0]} ${cursor[1]}`} />}
        {[...spots].map(([t, s]) => {
          const [d, n] = splitPin(t), p = R.get(d)!.pins.find((x) => x.name === n)!, flag = view.flags.get(t), text = pinText(p).replace(/（.*）/, '').replace('編碼器 ', '');
          return (
            <g key={t} className="pin" data-pin={t} data-from={view.from === t || undefined} data-flag={flag === undefined ? undefined : flag ? 'danger' : 'problem'} role="button" tabIndex={0} aria-label={fullLabel(R, t)} aria-pressed={view.from === t}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPin(t); } }} onPointerEnter={() => setHover(t)} onPointerLeave={() => setHover(null)}>
              <rect className="hit" x={s.dir > 0 ? s.x - 76 : s.x - 14} y={s.y - ROW / 2} width={90} height={ROW} /><circle cx={s.x} cy={s.y} r={6} style={p.color ? { fill: p.color } : undefined} /><text x={s.x - s.dir * 12} y={s.y + 4.5} textAnchor={s.dir > 0 ? 'end' : 'start'}>{text}</text><title>{fullLabel(R, t)}</title>
            </g>
          );
        })}
      </svg>
      {analysis.issues.length === 0 && doc.wires.length > 0 && <div className="scale">接線檢查通過</div>}
    </div>
  );
}
