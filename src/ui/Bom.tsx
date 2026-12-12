import { GradeBadge } from './icons.tsx';
import { useState } from 'react';
import { bomRows, costPerRobot, NOT_MODELLED, paramRows, toMeasure } from '../core/bom.ts';
import type { Doc, ResolvedMap } from '../core/doc.ts';
import { kg, num, shown } from './format.ts';

export function Bom({ doc, R }: { doc: Doc; R: ResolvedMap }) {
  const [n, setN] = useState(1), rows = bomRows(doc, R), cost = costPerRobot(rows, n), params = paramRows(R), todo = toMeasure(params), count = (g: string) => params.filter((p) => p.param.grade === g).length;
  if (!rows.length) return <p className="dim">還沒有零件。</p>;
  const csv = () => { const q = (s: unknown) => `"${String(s ?? '').replace(/"/g, '""')}"`, text = '﻿' + [['零件', '型號', '數量', '總重 g', '單價', '幣別', '來源', '查詢日期'], ...rows.map((r) => [r.name, r.model, r.qty, +(r.mass * 1000).toFixed(2), r.price?.tiers[0][1], r.price?.currency, r.price?.source, r.price?.date])].map((l) => l.map(q).join(',')).join('\r\n'), a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' })); a.download = `${doc.name} 零件表.csv`; a.click(); URL.revokeObjectURL(a.href); };
  return (
    <div>
      <div className="form"><label>做幾台<select value={n} onChange={(e) => setN(+e.target.value)}>{[1, 10, 50, 100, 500].map((x) => <option key={x}>{x}</option>)}</select></label><button onClick={csv}>匯出 CSV</button></div>
      <p className="rate"><strong>{Object.entries(cost.totals).map(([c, v]) => `${c} ${v.toFixed(2)}`).join(' ＋ ') || '沒有任何報價'}</strong><br />每台有報價的零件合計，未稅未運。{cost.missing.length > 0 && `還有 ${cost.missing.length} 種沒有報價。`}</p>
      <table><thead><tr><th>零件</th><th>數量</th><th>重量</th><th>單價</th></tr></thead><tbody>{rows.map((r) => <tr key={r.key}><td>{r.name}{r.model && <small>{r.model}</small>}</td><td>{r.qty}</td><td>{kg(r.mass)}</td><td>{r.price ? <a href={r.price.source} target="_blank" rel="noreferrer">{r.price.currency} {r.price.tiers[0][1]}{r.price.pack > 1 ? ` / ${r.price.pack} 個` : ''}</a> : r.make ? '自製' : '沒有報價'}</td></tr>)}</tbody></table>
      <h2>能不能拿去量產</h2>
      <div className="verdict"><strong>{todo.length ? `還不行：${todo.length} 個關鍵數值沒有自己量過` : '數值都量過了，但下面的現象沒有模擬'}</strong><p>這台用到的數值：A 級 {count('A')}、B 級 {count('B')}、C 級 {count('C')}、D 級 {count('D')}。</p>
        <details><summary>要先量的數值</summary><ul>{todo.slice(0, 40).map((r) => { const u = shown(r.param.unit, r.param.value); return <li key={`${r.type}${r.key}${r.param.value}`}><GradeBadge grade={r.param.grade} /> {r.type}・{r.param.label} {num(r.param.value * u.k)} {u.unit}</li>; })}</ul></details>
        <details><summary>沒有模擬的現象</summary><ul>{NOT_MODELLED.map((x) => <li key={x}>{x}</li>)}</ul></details></div>
    </div>
  );
}
