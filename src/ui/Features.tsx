/** 加工板的特徵清單：鑽孔、長槽、方形凹槽、角落圓角／倒角、上下緣倒角 */
import { useMemo } from 'react';
import { machine, type Feature } from '../core/features.ts';
import type { Poly } from '../core/shapes.ts';
import { Num } from './fields.tsx';

const MM = 1000, DEG = Math.PI / 180;
const NAMES: Record<Feature['kind'], string> = { hole: '鑽孔', slot: '長槽', pocket: '凹槽／窗口', fillet: '圓角', chamfer: '倒角' };

/** 凹槽用方形編輯：從輪廓的外框讀回中心與大小 */
const rectOf = (poly: Poly) => { const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]); const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys); return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 }; };
const rect = (cx: number, cy: number, w: number, h: number): Poly => [[cx - w / 2, cy - h / 2], [cx + w / 2, cy - h / 2], [cx + w / 2, cy + h / 2], [cx - w / 2, cy + h / 2]] as unknown as Poly;

export function Features({ poly, h, seg, steps, features, set }: { poly: Poly; h: number; seg: number; steps: number; features: readonly Feature[]; set: (f: Feature[], tag?: string) => void }) {
  const m = useMemo(() => machine(poly, h, features, { seg, steps }), [poly, h, features, seg, steps]);
  const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length, cy = poly.reduce((s, p) => s + p[1], 0) / poly.length;
  const add = (f: Feature) => set([...features, f]);
  const put = (i: number, f: Feature, tag?: string) => set(features.map((x, j) => (j === i ? f : x)), tag && `feat-${i}-${tag}`);
  const drop = (i: number) => set(features.filter((_, j) => j !== i));
  const corner = (e: number) => `第 ${e + 1} 個角`;
  const depthRow = (i: number, f: Feature & ({ through: true } | { depth: number; side?: 'top' | 'bottom' })) => {
    const through = 'through' in f || f.depth >= h;
    return (
      <>
        <label className="pick"><span>深度</span><select value={through ? 'through' : 'blind'} onChange={(e) => { const { through: _t, depth: _d, side: _s, ...rest } = f as Feature & { through?: true; depth?: number; side?: string }; put(i, (e.target.value === 'through' ? { ...rest, through: true } : { ...rest, depth: h / 2, side: 'top' }) as Feature); }}><option value="through">貫穿</option><option value="blind">不貫穿（盲孔）</option></select></label>
        {!through && 'depth' in f && <>
          <Num label="挖多深" unit="mm" value={+(f.depth * MM).toFixed(3)} min={0.01} onChange={(v) => put(i, { ...f, depth: v / MM } as Feature, 'depth')} />
          <label className="pick"><span>從哪面</span><select value={f.side ?? 'top'} onChange={(e) => put(i, { ...f, side: e.target.value as 'top' | 'bottom' } as Feature)}><option value="top">上面</option><option value="bottom">下面</option></select></label>
        </>}
      </>
    );
  };
  return (
    <div className="features">
      <div className="chips">
        <button onClick={() => add({ kind: 'hole', at: [cx, cy], d: 0.0032, through: true })}>＋鑽孔</button>
        <button onClick={() => add({ kind: 'slot', at: [cx, cy], len: 0.01, w: 0.0032, angle: 0, through: true })}>＋長槽</button>
        <button onClick={() => add({ kind: 'pocket', poly: rect(cx, cy, 0.02, 0.01), depth: h / 2, side: 'top' })}>＋凹槽</button>
        <button onClick={() => add({ kind: 'fillet', edge: 0, r: 0.003 })}>＋角落圓角</button>
        <button onClick={() => add({ kind: 'chamfer', edge: 'top', r: Math.min(0.0005, h / 3) })}>＋邊緣倒角</button>
      </div>
      {features.length === 0 && <p className="note">還沒有加工。位置是相對板子外形的座標（mm）：前後、左右，和畫外形的畫布相同。</p>}
      <ol className="feat-list">
        {features.map((f, i) => {
          const bad = m.problems.filter((p) => p.feature === i);
          return (
            <li key={i} data-bad={bad.length > 0 || undefined}>
              <div className="feat-head"><strong>{i + 1}. {NAMES[f.kind]}</strong><button className="link" onClick={() => drop(i)}>刪除</button></div>
              <div className="grid2">
                {(f.kind === 'hole' || f.kind === 'slot') && <>
                  <Num label="中心 前後" unit="mm" value={+(f.at[0] * MM).toFixed(3)} onChange={(v) => put(i, { ...f, at: [v / MM, f.at[1]] }, 'x')} />
                  <Num label="中心 左右" unit="mm" value={+(f.at[1] * MM).toFixed(3)} onChange={(v) => put(i, { ...f, at: [f.at[0], v / MM] }, 'y')} />
                </>}
                {f.kind === 'hole' && <Num label="直徑" unit="mm" value={+(f.d * MM).toFixed(3)} min={0.1} step={0.1} onChange={(v) => put(i, { ...f, d: v / MM }, 'd')} />}
                {f.kind === 'slot' && <>
                  <Num label="長（兩端圓心距）" unit="mm" value={+(f.len * MM).toFixed(3)} min={0} onChange={(v) => put(i, { ...f, len: v / MM }, 'len')} />
                  <Num label="寬" unit="mm" value={+(f.w * MM).toFixed(3)} min={0.1} step={0.1} onChange={(v) => put(i, { ...f, w: v / MM }, 'w')} />
                  <Num label="角度" unit="°" value={+((f.angle ?? 0) / DEG).toFixed(2)} step={5} onChange={(v) => put(i, { ...f, angle: v * DEG }, 'a')} />
                </>}
                {(f.kind === 'hole' || f.kind === 'slot') && depthRow(i, f)}
                {f.kind === 'pocket' && (() => { const r = rectOf(f.poly); return <>
                  <Num label="中心 前後" unit="mm" value={+(r.cx * MM).toFixed(3)} onChange={(v) => put(i, { ...f, poly: rect(v / MM, r.cy, r.w, r.h) }, 'x')} />
                  <Num label="中心 左右" unit="mm" value={+(r.cy * MM).toFixed(3)} onChange={(v) => put(i, { ...f, poly: rect(r.cx, v / MM, r.w, r.h) }, 'y')} />
                  <Num label="長（前後）" unit="mm" value={+(r.w * MM).toFixed(3)} min={0.1} onChange={(v) => put(i, { ...f, poly: rect(r.cx, r.cy, v / MM, r.h) }, 'w')} />
                  <Num label="寬（左右）" unit="mm" value={+(r.h * MM).toFixed(3)} min={0.1} onChange={(v) => put(i, { ...f, poly: rect(r.cx, r.cy, r.w, v / MM) }, 'h')} />
                  <Num label="挖多深" unit="mm" value={+(f.depth * MM).toFixed(3)} min={0.01} onChange={(v) => put(i, { ...f, depth: v / MM }, 'depth')} />
                  <label className="pick"><span>從哪面</span><select value={f.side ?? 'top'} onChange={(e) => put(i, { ...f, side: e.target.value as 'top' | 'bottom' })}><option value="top">上面</option><option value="bottom">下面</option></select></label>
                </>; })()}
                {(f.kind === 'fillet' || f.kind === 'chamfer') && <>
                  <label className="pick"><span>位置</span>
                    <select value={typeof f.edge === 'number' ? `c${f.edge}` : typeof f.edge === 'string' ? f.edge : `f${f.edge.feature}-${f.edge.side}`} onChange={(e) => { const v = e.target.value; put(i, { ...f, edge: v.startsWith('c') ? +v.slice(1) : v === 'top' || v === 'bottom' ? v : { feature: +v.slice(1, v.indexOf('-')), side: v.endsWith('bottom') ? 'bottom' : 'top' } }); }}>
                      {poly.map((_, e) => <option key={e} value={`c${e}`}>{corner(e)}（直立的角）</option>)}
                      <option value="top">上緣一整圈</option><option value="bottom">下緣一整圈</option>
                      {features.map((g, k) => (g.kind === 'hole' || g.kind === 'slot' || g.kind === 'pocket') && k !== i ? <option key={`f${k}`} value={`f${k}-top`}>第 {k + 1} 項的上口（沉頭）</option> : null)}
                      {features.map((g, k) => (g.kind === 'hole' || g.kind === 'slot' || g.kind === 'pocket') && k !== i ? <option key={`fb${k}`} value={`f${k}-bottom`}>第 {k + 1} 項的下口</option> : null)}
                    </select>
                  </label>
                  <Num label={f.kind === 'fillet' ? '半徑' : '切掉的寬'} unit="mm" value={+(f.r * MM).toFixed(3)} min={0.01} step={0.1} onChange={(v) => put(i, { ...f, r: v / MM }, 'r')} />
                </>}
              </div>
              {bad.map((p, k) => <p key={k} className="feat-bad">做不到：{p.message}（這一項先跳過，其他照做）</p>)}
            </li>
          );
        })}
      </ol>
      {m.problems.filter((p) => p.feature < 0).map((p, k) => <p key={k} className="feat-bad">{p.message}</p>)}
      <small>圓孔用等面積的多邊形，重量與重心準確；上下緣倒角、圓角與沉頭是分層近似（「上下緣倒角分層」越多越細）。孔和槽不能互相碰到或碰到板邊。</small>
    </div>
  );
}
