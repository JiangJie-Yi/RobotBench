import { useMemo } from 'react';
import { fullLabel } from '../core/circuit.ts';
import type { Doc, Placed, ResolvedMap } from '../core/doc.ts';
import { GAUGES, harness, type Peak } from '../core/harness.ts';
import type { Route } from '../core/routes.ts';
import type { Change } from './Inspector.tsx';

/** 每條線的線徑、長度、電流與壓降；不合格的排前面 */
export function HarnessTable({ doc, R, P, routes, peak, change, show }: { doc: Doc; R: ResolvedMap; P: Map<string, Placed>; routes: readonly (Route | null)[]; peak: Peak; change: Change; show: (pins: string[]) => void }) {
  const rows = useMemo(() => { try { return harness(doc, R, P, peak, { routes }); } catch { return []; } }, [doc, R, P, peak, routes]);
  if (!rows.length) return null;
  const order = rows.map((r, i) => i).sort((a, b) => Number(rows[a].ok) - Number(rows[b].ok) || rows[b].amps - rows[a].amps), bad = rows.filter((r) => !r.ok).length, measured = Object.keys(peak).length > 0;
  const pick = (key: string, g: number | null) => change((d) => { const gauges = { ...(d.gauges ?? {}) }; if (g === null) delete gauges[key]; else gauges[key] = g; return { ...d, gauges }; }, 'gauge');
  const total = new Map<string, number>();
  for (const r of rows) total.set(r.gauge, (total.get(r.gauge) ?? 0) + r.length);
  return (
    <details className="fold"><summary>線徑與壓降{bad ? `（${bad} 條不合格）` : ''}</summary>
      <small>{measured ? '有跑過測試的馬達與伺服用這次的峰值電流，其他用額定值估（標「估」）。' : '還沒跑過測試：馬達與伺服用堵轉電流、全部同時堵轉估計（標「估」），偏保守。'}線長是走線長度或直線距離乘上繞線餘量；載流量是單條線在空氣中，成束沒有降額。</small>
      <table className="harness"><thead><tr><th>線</th><th>線徑</th><th>長</th><th>電流</th><th>來回壓降</th></tr></thead><tbody>
        {order.map((i) => { const r = rows[i], [a, b] = r.wire.split('|'), mine = doc.gauges?.[r.wire];
          return <tr key={r.wire} data-bad={!r.ok || undefined} title={r.why.join('\n')}>
            <td><button className="link" onClick={() => show([a, b])}>{fullLabel(R, a)} → {fullLabel(R, b)}</button>{!r.ok && <small>{r.why.filter((w) => !w.startsWith('電流是')).join('；')}</small>}</td>
            <td><select aria-label={`${fullLabel(R, a)} 到 ${fullLabel(R, b)} 的線徑`} value={mine ?? ''} onChange={(e) => pick(r.wire, e.target.value ? Number(e.target.value) : null)}><option value="">自動 {r.gauge}</option>{GAUGES.map((g) => <option key={g} value={g}>{g} AWG</option>)}</select></td>
            <td>{Math.round(r.length * 1000)} mm</td><td>{r.amps.toFixed(r.amps < 1 ? 2 : 1)} A{r.est ? <small> 估</small> : null}</td><td>{r.drop.toFixed(r.drop < 0.1 ? 3 : 2)} V</td>
          </tr>; })}
      </tbody></table>
      <small>用量：{[...total].sort((x, y) => parseInt(x[0]) - parseInt(y[0])).map(([g, l]) => `${g} ${(l * 2).toFixed(2)} m`).join('、')}（來回兩條，沒有算接頭）</small>
    </details>
  );
}
