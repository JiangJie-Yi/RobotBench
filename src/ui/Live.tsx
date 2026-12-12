import { useEffect, useRef, useState, type RefObject } from 'react';
import type { Channel, HeatStat, PartStat } from '../core/sim.ts';
import type { ResolvedMap } from '../core/doc.ts';
import { num } from './format.ts';

/** 畫布要實際色碼：從目前主題的 CSS 變數讀 */
const cssVar = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
export interface History { t: number[]; v: number[][] }
const SPAN = 10;
/** 一直在跳的數字，小數位固定才看得清楚 */
const show = (v: number) => { const a = Math.abs(v); return (a < 0.0005 ? 0 : v).toFixed(a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : 3); };
/** 最近 10 秒的曲線；縱軸依資料自動調整，一定包含 0 */
function Chart({ history, index, channel, drop }: { history: RefObject<History>; index: number; channel: Channel; drop: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null), label = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const c = ref.current!, w = c.clientWidth, h = c.clientHeight;
      if (!w) return;
      const k = devicePixelRatio, pw = Math.round(w * k), ph = Math.round(h * k);
      if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; }
      const g = c.getContext('2d')!, d = history.current, ys = d.v.map((v) => v[index] ?? 0);
      g.setTransform(k, 0, 0, k, 0, 0); g.clearRect(0, 0, w, h);
      let lo = 0, hi = 0;
      for (const y of ys) { lo = Math.min(lo, y); hi = Math.max(hi, y); }
      const nice = (x: number) => { if (x < 1e-9) return 0; const p = 10 ** Math.floor(Math.log10(x)); return [1, 2, 5, 10].find((m) => m * p >= x - 1e-12)! * p; };
      // 幾乎貼著 0 的那一側不用留刻度
      const span = hi - lo;
      hi = hi < span * 0.02 ? 0 : nice(hi); lo = -lo < span * 0.02 ? 0 : -nice(-lo);
      if (hi === lo) hi = 1;
      const Y = (y: number) => h - 3 - ((y - lo) / (hi - lo)) * (h - 6);
      label.current!.textContent = `${num(lo)} 到 ${num(hi)} ${channel.unit}`;
      g.lineWidth = 1; g.strokeStyle = cssVar('--line', '#b9c3bb'); g.beginPath(); g.moveTo(0, Y(0)); g.lineTo(w, Y(0)); g.stroke();
      if (!ys.length) return;
      const end = d.t[d.t.length - 1];
      g.strokeStyle = cssVar('--pine', '#234a42'); g.lineWidth = 1.5; g.lineJoin = 'round'; g.beginPath();
      ys.forEach((y, i) => g.lineTo(w - ((end - d.t[i]) / SPAN) * w, Y(y)));
      g.stroke();
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [history, index, channel]);
  return <figure className="chart"><figcaption>{channel.group}・{channel.label}<span ref={label} /><button className="link" aria-label={`移除 ${channel.group} ${channel.label} 曲線`} onClick={drop}>移除</button></figcaption><canvas ref={ref} role="img" aria-label={`${channel.group}${channel.label}曲線，最近 10 秒`} /></figure>;
}

const minutes = (s: number) => (s < 90 ? `${Math.max(1, Math.round(s))} 秒` : s < 5400 ? `${Math.round(s / 60)} 分鐘` : `${(s / 3600).toFixed(1)} 小時`);
/** 跑完後：這次最高溫，與一直重複同樣動作的穩態溫度 */
function HeatTable({ heat, ambient, R }: { heat: readonly HeatStat[]; ambient: number; R: ResolvedMap }) {
  const rows = [...heat].sort((a, b) => b.steady - b.limit - (a.steady - a.limit));
  return (
    <details className="fold" open><summary>溫度（環境 {ambient} °C）</summary>
      <table><thead><tr><th>零件</th><th>這次最高</th><th>一直重複這個動作</th><th>上限</th></tr></thead><tbody>
        {rows.map((h) => <tr key={h.id} data-bad={h.steady > h.limit || h.peak > h.limit || undefined}><td>{R.get(h.id)?.part.name ?? h.id}{h.sensor ? '（殼內）' : h.kind === 'winding' ? '（繞組）' : ''}</td><td>{h.peak.toFixed(1)} °C</td>
          <td>{h.steady.toFixed(0)} °C{h.toLimit !== null && <small>{h.toLimit === 0 ? '，已超過上限' : `，約 ${minutes(h.toLimit)}到上限`}</small>}</td><td>{h.limit} °C{h.kind === 'board' || h.sensor ? '（保護）' : ''}</td></tr>)}
      </tbody></table>
      <small>「一直重複」是用這次的平均發熱算的穩態溫度。熱阻與時間常數大多是 D 級假設，只能當量級參考；裝進外殼、貼著別的熱源或有風都會差很多。</small>
    </details>
  );
}

export function Live({ channels, values, time, history, stats, heat, ambient, R }: { channels: readonly Channel[]; values: readonly number[]; time: number | null; history: RefObject<History>; stats: readonly PartStat[]; heat: readonly HeatStat[]; ambient: number; R: ResolvedMap }) {
  const [charts, setCharts] = useState<string[]>(['pitch', 'speed']);
  if (!channels.length) return <p className="dim">按「執行」後，這裡會列出這台機器人的全部數值：姿態、每顆馬達、電池、引擎。點一個數值就能看曲線。</p>;
  const shown = charts.map((k) => channels.findIndex((c) => c.key === k)).filter((i) => i >= 0), groups = [...new Set(channels.map((c) => c.group))];
  const toggle = (k: string) => setCharts((c) => (c.includes(k) ? c.filter((x) => x !== k) : [...c, k].slice(-5)));
  return (
    <div>
      <p>模擬時間 <strong>{time?.toFixed(1) ?? '–'} s</strong></p>
      {shown.map((i) => <Chart key={channels[i].key} history={history} index={i} channel={channels[i]} drop={() => toggle(channels[i].key)} />)}
      {stats.length > 0 && <details className="fold" open><summary>這次馬達用量</summary><table><thead><tr><th>馬達</th><th>最大扭力</th><th>平均（均方根）</th><th>可長時間用</th></tr></thead><tbody>{stats.map((s) => { const r = R.get(s.id), c = r?.s.continuous; return <tr key={s.id} data-bad={(c && s.rmsTorque > c) || undefined}><td>{r?.part.name ?? s.id}</td><td>{num(s.peakTorque)} N·m</td><td>{num(s.rmsTorque)} N·m</td><td>{c ? `${num(c)} N·m` : '沒有資料'}</td></tr>; })}</tbody></table></details>}
      {heat.length > 0 && <HeatTable heat={heat} ambient={ambient} R={R} />}
      {groups.map((g) => <div key={g} className="chgroup"><h3>{g}</h3>{channels.map((c, i) => c.group === g && <button key={c.key} aria-pressed={charts.includes(c.key)} onClick={() => toggle(c.key)}><span>{c.label}</span><b>{values[i] === undefined ? '–' : show(values[i])} {c.unit}</b></button>)}</div>)}
    </div>
  );
}
