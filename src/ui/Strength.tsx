import { useMemo } from 'react';
import type { Doc, Placed, ResolvedMap } from '../core/doc.ts';
import { strengthReport } from '../core/strength.ts';

// 很小的應力不能顯示成 0.00（看起來像沒受力）：小於 0.01 MPa 改用三位有效數字
const mpa = (pa: number) => { const v = pa / 1e6; return `${v !== 0 && Math.abs(v) < 0.01 ? v.toPrecision(3) : v.toFixed(Math.abs(v) < 1 ? 2 : 1)} MPa`; };
/** 結構件靜止時的應力與下垂；算不準的列出原因 */
export function StrengthTable({ doc, R, P, select }: { doc: Doc; R: ResolvedMap; P: Map<string, Placed>; select: (ids: string[]) => void }) {
  const items = useMemo(() => { try { return strengthReport(doc, R, P); } catch { return []; } }, [doc, R, P]);
  if (!items.length) return null;
  const done = items.flatMap((i) => (i.ok ? [i] : [])).sort((a, b) => Math.min(a.sf, a.buckle) - Math.min(b.sf, b.buckle)), skipped = items.flatMap((i) => (i.ok ? [] : [i]));
  return (
    <details className="fold"><summary>結構強度（算了 {done.length} 顆，略過 {skipped.length} 顆）</summary>
      <small>只算靜止時的重量，零件當成樑：懸臂或兩點支撐。沒算動作加速度、衝擊、疲勞、螺絲孔。安全係數低於 2 會警告；材料強度在零件上可以改。</small>
      {done.length > 0 && <table><thead><tr><th>零件</th><th>受力</th><th>最大應力</th><th>材料強度</th><th>安全係數</th><th>下垂</th></tr></thead><tbody>
        {done.map((i) => { const sf = Math.min(i.sf, i.buckle);
          return <tr key={i.id} data-bad={sf < 2 || undefined} title={[i.section, ...i.notes].join('\n')}>
            <td><button className="link" onClick={() => select([i.id])}>{i.name}</button></td><td>{i.kind === 'cantilever' ? '懸臂' : '兩點支撐'} {Math.round(i.result.span * 1000)} mm</td>
            <td>{mpa(i.eq)}</td><td>{mpa(i.yield)}<small> {i.params.yield.grade} 級</small></td><td>{sf > 999 ? '> 999' : sf.toFixed(sf < 10 ? 1 : 0)}{i.buckle < i.sf && sf < 10 ? <small> 挫屈</small> : null}</td><td>{(i.result.sag * 1000).toFixed(i.result.sag < 0.001 ? 3 : 1)} mm</td>
          </tr>; })}
      </tbody></table>}
      {skipped.length > 0 && <details className="fold"><summary>略過的 {skipped.length} 顆</summary><ul className="notes">{skipped.map((i) => <li key={i.id}><button className="link" onClick={() => select([i.id])}>{i.name}</button>：{i.why}</li>)}</ul></details>}
    </details>
  );
}
