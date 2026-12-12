import { GradeBadge } from './icons.tsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { percentile, sensitivity } from '../core/analysis.ts';
import type { Doc, Trial } from '../core/doc.ts';
import { wilson, type TrialResult } from '../core/run.ts';
import { DEG } from '../core/math.ts';
import type { FromWorker, ToWorker } from '../worker.ts';
import { Num } from './fields.tsx';
import { num } from './format.ts';
import type { Change } from './Inspector.tsx';
import { newWorker } from './newWorker.ts';

const ROWS: [string, (r: TrialResult) => number | null, number, string][] = [['最大傾斜', (r) => r.maxTiltDeg, 1, '°'], ['最遠離開起點', (r) => r.maxDrift, 2, 'm'], ['最大偏轉', (r) => r.maxTurnDeg, 1, '°'], ['最高速度', (r) => r.topSpeed, 2, 'm/s'], ['馬達峰值電流', (r) => r.peakCurrent, 2, 'A'], ['續航', (r) => r.enduranceH, 1, 'h'], ['連續運轉離溫度上限', (r) => r.heatMargin, 0, '°C']];

export function Batch({ doc, change, ready }: { doc: Doc; change: Change; ready: boolean }) {
  const [count, setCount] = useState(100), [results, setResults] = useState<TrialResult[]>([]), [ran, setRan] = useState<{ doc: Doc; total: number } | null>(null), [running, setRunning] = useState(false), [problem, setProblem] = useState('');
  const pool = useRef<Worker[]>([]), watchdog = useRef(0), gen = useRef(0), t = doc.trial;
  const set = (x: Partial<Trial>) => change((d) => ({ ...d, trial: { ...d.trial, ...x } }), 'trial');
  const stop = useCallback(() => { gen.current++; pool.current.forEach((w) => w.terminate()); pool.current = []; clearTimeout(watchdog.current); setRunning(false); }, []);
  useEffect(() => stop, [stop]);
  const start = async () => {
    stop(); setResults([]); setProblem(''); setRan({ doc, total: count }); setRunning(true);
    // Arduino C++：先編譯（按過「執行」就已經編好，不會重編）
    let wasm: Uint8Array | undefined;
    const me = gen.current;
    if (doc.lang === 'cpp') {
      try { const r = await (await import('../arduino/compile.ts')).compileSketch(doc.program, 'esp32'); if (!r.wasm) { setProblem('C++ 程式編譯不過。先在「執行」看錯誤訊息並修正。'); setRunning(false); return; } wasm = r.wasm; } catch (e) { setProblem(e instanceof Error ? e.message : String(e)); setRunning(false); return; }
      if (gen.current !== me) return; // 編譯時按了停止
    }
    const size = Math.max(1, Math.min(6, navigator.hardwareConcurrency - 2, count)), fail = (m: string) => { setProblem(m); stop(); };
    const feed = () => { clearTimeout(watchdog.current); watchdog.current = window.setTimeout(() => fail('模擬超過 60 秒沒有進展，已停止。請檢查迴圈裡是否有 time.sleep_ms()（C++ 是 delay()）。'), 60000); };
    feed();
    let alive = size;
    for (let i = 0; i < size; i++) {
      const w = newWorker();
      pool.current.push(w);
      w.onmessage = (e: MessageEvent<FromWorker>) => { const m = e.data; if (m.type === 'trial') { feed(); setResults((r) => [...r, m.result]); } else if (m.type === 'end') { if (--alive === 0) stop(); } else if (m.type === 'crash') fail(m.message); };
      w.onerror = (e) => fail(e.message || '模擬器載入失敗');
      w.postMessage({ type: 'batch', doc, seeds: Array.from({ length: count }, (_, k) => k + 1).filter((s) => s % size === i), ...(wasm ? { wasm: wasm.slice() } : {}) } satisfies ToWorker);
    }
  };
  const ok = results.filter((r) => r.ok), bad = results.filter((r) => !r.ok), [lo, hi] = results.length ? wilson(ok.length, results.length) : [0, 0];
  const top = useMemo(() => (running || !ran ? null : sensitivity(ran.doc, results)), [running, ran, results]);
  return (
    <div>
      <p>每一台都從規格公差裡隨機抽出不同的零件，再跑你的程式。用來估計量產時有多少台會過關。</p>
      <details className="fold" open><summary>試驗條件</summary>
        <div className="grid2">
          <Num label="時間" unit="秒" min={1} max={120} value={t.seconds} onChange={(v) => set({ seconds: v })} /><Num label="起始前傾" unit="°" min={-45} max={45} value={+(t.tilt / DEG).toFixed(2)} onChange={(v) => set({ tilt: v * DEG })} />
          <Num label="推力" unit="N" min={0} max={100000} value={t.pushForce} onChange={(v) => set({ pushForce: v })} /><Num label="推的時刻" unit="秒" min={0} max={120} value={t.pushAt} onChange={(v) => set({ pushAt: v })} />
          <Num label="推的方向" unit="°" step={15} min={-180} max={180} value={t.pushDir} onChange={(v) => set({ pushDir: v })} /><Num label="推多久" unit="秒" step={0.05} min={0.01} max={10} value={t.pushTime} onChange={(v) => set({ pushTime: v })} />
          <Num label="傾斜上限" unit="°" min={0} max={180} value={t.maxTilt} onChange={(v) => set({ maxTilt: v })} /><Num label="偏轉上限" unit="°" min={0} max={3600} value={t.maxTurn} onChange={(v) => set({ maxTurn: v })} />
        </div>
        <small>方向 0° 是往前、90° 往左。上限填 0 代表不檢查。</small>
        <label className="check"><input type="checkbox" checked={t.needPass} onChange={(e) => set({ needPass: e.target.checked })} />程式要印出 PASS 才算過關</label>
      </details>
      <div className="form"><label>台數<select value={count} onChange={(e) => setCount(+e.target.value)} disabled={running}>{[20, 100, 300, 1000].map((n) => <option key={n}>{n}</option>)}</select></label><button className="primary" disabled={!ready && !running} onClick={running ? stop : () => void start()}>{running ? '停止' : '開始模擬'}</button></div>
      {!ready && <p className="dim">接線通過、ESP32 有電之後才能跑。</p>}
      {running && <progress max={ran!.total} value={results.length} />}
      {problem && <pre className="bad">{problem}</pre>}
      {results.length > 0 && <>
        <p className="rate"><strong>{ok.length} / {results.length} 台過關</strong><br />推估整批 {(lo * 100).toFixed(1)}% 到 {(hi * 100).toFixed(1)}%（95% 信賴區間，前提是公差假設正確）</p>
        {ran && ran.doc !== doc && !running && <p className="dim">設計或條件改過了，這是修改前的結果。</p>}
        {ok.length > 0 && <table><thead><tr><th>過關的</th><th>中間值</th><th>最差 5%</th></tr></thead><tbody>{ROWS.map(([label, f, d, u]) => { const v = ok.map(f).filter((x): x is number => x !== null); return v.length ? <tr key={label}><td>{label}</td><td>{percentile(v, 0.5).toFixed(d)} {u}</td><td>{percentile(v, label === '續航' || label.startsWith('連續') ? 0.05 : 0.95).toFixed(d)} {u}</td></tr> : null; })}</tbody></table>}
        {bad.length > 0 && <details className="fold"><summary>沒過的 {bad.length} 台</summary><ul className="notes">{bad.slice(0, 12).map((r) => <li key={r.seed}>第 {r.seed} 台：{r.error ?? r.heat.find((h) => h.damage)?.text ?? (r.failedAt !== null ? `${r.failedAt.toFixed(1)} 秒時傾斜超過上限` : t.needPass && !r.passed ? '程式沒有印出 PASS' : `偏轉 ${r.maxTurnDeg.toFixed(0)}°`)}</li>)}</ul></details>}
        {top && results.length >= 20 && <><h2>影響最大的數值</h2>{top.items.length ? <table><tbody>{top.items.slice(0, 8).map((i) => <tr key={`${i.part}${i.param.label}`}><td><GradeBadge grade={i.param.grade} /> {i.part}・{i.param.label}</td><td>{num(Math.round(Math.abs(i.corr) * 100))}%</td></tr>)}</tbody></table> : <p className="dim">看不出哪個數值特別重要，可以增加台數。</p>}</>}
      </>}
    </div>
  );
}
