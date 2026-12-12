import type { Analysis } from '../core/circuit.ts';
import { fullLabel } from '../core/circuit.ts';
import { autoWire } from '../core/autowire.ts';
import { sameWire, type Doc, type Placed, type ResolvedMap } from '../core/doc.ts';
import type { Change } from './Inspector.tsx';
import type { WireView } from './Viewport.ts';
import type { Route } from '../core/routes.ts';
import type { Peak } from '../core/harness.ts';
import { HarnessTable } from './Harness.tsx';

export function WireSide({ doc, R, P, analysis, change, view, say, show, unplug, pinout, routes, peak }: { doc: Doc; R: ResolvedMap; P: Map<string, Placed>; analysis: Analysis; change: Change; view: WireView; say: (s: string) => void; show: (pins: string[]) => void; unplug: () => void; pinout: () => void; routes: readonly (Route | null)[]; peak: Peak }) {
  const danger = analysis.issues.filter((i) => i.danger), rest = analysis.issues.filter((i) => !i.danger), board = doc.parts.some((p) => p.type === 'esp32');
  const fill = () => { const r = autoWire(doc, R, P); if (r.wires.length) change((d) => ({ ...d, wires: [...d.wires, ...r.wires.filter((w) => !d.wires.some((x) => sameWire(x, w)))] })); say(`${r.wires.length ? `補了 ${r.wires.length} 條線` : '沒有可以補的線'}${r.short.length ? `。還缺：${r.short.join('、')}` : ''}`); };
  const list = (items: typeof danger, cls: string) => <ul className={`issues ${cls}`}>{items.map((i) => <li key={i.text}><button className="link" onClick={() => show(i.pins)}>{i.text}</button></li>)}</ul>;
  return (
    <div>
      {view.picked && <div className="picked"><strong>{fullLabel(R, view.picked[0])}</strong> 接 <strong>{fullLabel(R, view.picked[1])}</strong><div className="row"><button onClick={unplug}>拔掉這條線</button></div></div>}
      <div className="verdict" data-ready={analysis.ready || undefined}>
        <strong>{danger.length ? '不能通電' : analysis.ready ? (rest.length ? '可以通電，還有沒接好的地方' : '接線檢查通過') : board ? 'ESP32 還沒有電' : '沒有控制板，只能看物理動作'}</strong>
        {list(danger, 'danger')}{list(rest, '')}
        <small>共 {doc.wires.length} 條線。上面檢查電壓、極性、短路與訊號方向；線徑與壓降在下面，保險絲要自己選。</small>
      </div>
      <div className="row"><button className="primary" onClick={fill}>補上缺的線</button><button disabled={!doc.wires.length} onClick={() => change((d) => ({ ...d, wires: [] }))}>全部拔掉</button></div>
      <button className="wide" disabled={!analysis.circuit.controller} onClick={pinout}>把腳位設定加到程式開頭</button>
      <HarnessTable doc={doc} R={R} P={P} routes={routes} peak={peak} change={change} show={show} />
      <p className="dim">點一個腳位再點另一個就接起來，也可以直接拖過去。點線可以拔掉。</p>
    </div>
  );
}
