import { useMemo, useRef, useState, type PointerEvent as RP } from 'react';
import { bound } from '../core/vars.ts';
import { DEFAULT_POLY, frameOf, massOf, partById, subtree, type Doc, type Placed, type Resolved, type ResolvedMap } from '../core/doc.ts';
import { attach, jointBetween, moveTo, neighbours, patch, reshape, type JointKind } from '../core/edit.ts';
import { MATERIALS } from '../core/materials.ts';
import { DEG, fromEuler, toEuler, type Vec3 } from '../core/math.ts';
import type { Grade, Param } from '../core/param.ts';
import { parseStl, polyProblem, type Poly } from '../core/shapes.ts';
import { Fold, Num } from './fields.tsx';
import { Features } from './Features.tsx';
import { frameText, GRADE_WORDS, plainOf } from './plain.ts';
import { GradeBadge, Icon } from './icons.tsx';
import { kg, num, shown } from './format.ts';

export type Change = (f: (d: Doc) => Doc, tag?: string) => void;
interface Props { doc: Doc; R: ResolvedMap; P: Map<string, Placed>; id: string; change: Change; act: { move: () => void; copy: () => void; mirror: () => void; remove: () => void; keep: () => void; focus: () => void; wires: () => void } }
const GRADES = Object.fromEntries(Object.entries(GRADE_WORDS).map(([g, w]) => [g, `${g} ${w.word}：${w.note}`])) as Record<Grade, string>;
const KINDS: [JointKind, string, string][] = [['hinge', '鉸鏈（轉動）', '沒有動力，可以加角度限制、彈簧、阻尼'], ['slide', '滑軌（直線）', '沒有動力，可以加行程限制、彈簧、阻尼，就是避震器'], ['ball', '球關節', '三個方向都能轉，沒有動力'], ['servo', '伺服（有動力）', '自訂伺服，用程式控制角度；規格要換成實際買的型號']];
const AXES: [string, [number, number, number]][] = [['左右（像門軸橫放、膝蓋）', [0, 1, 0]], ['前後（像左右擺動）', [1, 0, 0]], ['上下（像轉盤、門軸）', [0, 0, 1]]];
/** 讓這顆零件可以相對旁邊的零件動：在兩者接觸的地方放一個轉軸 */
function JointMaker({ doc, R, id, change }: { doc: Doc; R: ResolvedMap; id: string; change: Change }) {
  const near = useMemo(() => neighbours(doc, id), [doc, id]), [kind, setKind] = useState<JointKind>('hinge'), [axis, setAxis] = useState(0), [base, setBase] = useState(''), [msg, setMsg] = useState('');
  const to = near.includes(base) ? base : near[0] ?? '';
  const make = () => { const r = jointBetween(doc, id, to, kind, AXES[axis][1]); if ('error' in r) { setMsg(r.error); return; } change(() => r.doc); setMsg(`加好了「${R.get(to)!.part.name}」和這顆之間的${KINDS.find((k) => k[0] === kind)![1]}。設定在結構裡的「${partById(r.doc, r.id)!.name}」。`); };
  return (
    <Fold title="讓它可以動（加關節）">
      {!near.length ? <small>這顆零件沒有碰到別的零件。先把它貼到要相連的零件旁邊（5 mm 以內）。</small> : <>
        <label className="pick"><span>相對於</span><select value={to} onChange={(x) => setBase(x.target.value)}>{near.map((n) => <option key={n} value={n}>{R.get(n)!.part.name}</option>)}</select></label>
        <label className="pick"><span>種類</span><select value={kind} onChange={(x) => setKind(x.target.value as JointKind)}>{KINDS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></label>
        <label className="pick"><span>{kind === 'slide' ? '滑動方向' : '轉軸方向'}</span><select value={axis} onChange={(x) => setAxis(+x.target.value)} disabled={kind === 'ball'}>{AXES.map(([label], i) => <option key={i} value={i}>{label}</option>)}</select></label>
        <small>{KINDS.find((k) => k[0] === kind)![2]}。轉軸放在兩顆零件接觸面的中心，這顆和裝在它上面的會一起動；方向是世界座標。</small>
        <button className="wide" onClick={make}>加關節</button>
      </>}
      {msg && <small role="status">{msg}</small>}
    </Fold>
  );
}
const today = () => new Date().toISOString().slice(0, 10);

export function Inspector({ doc, R, P, id, change, act }: Props) {
  const p = partById(doc, id)!, r = R.get(id)!, t = r.type, kids = subtree(doc, id).length - 1, e = toEuler(p.rot).map((v) => { const w = v - 360 * Math.round(v / 360); return Math.abs(w + 180) < 1e-6 ? 180 : w; });
  const edit = (f: Partial<typeof p>, tag?: string) => change((d) => patch(d, id, (x) => ({ ...x, ...f })), tag && `${id}.${tag}`);
  const shape = (f: Partial<typeof p>, tag: string) => change((d) => reshape(d, id, (x) => ({ ...x, ...f })), `${id}.${tag}`);
  // 被變數算式或左右對稱綁住的欄位停用（改了也會被蓋回）
  const bd = bound(doc, id), locked = (key: string) => !!bd.follows || bd.fields.includes(key);
  const below = new Set(subtree(doc, id)), j = r.joint, q = doc.pose[id] ?? 0, ju = j && shown(j.type === 'slide' ? 'm' : 'rad');
  return (
    <div className="inspector">
      <input className="title" aria-label="名稱" value={p.name} onChange={(x) => edit({ name: x.target.value }, 'name')} />
      <p className="dim">{t.name}{t.model && `，${t.model}`}，{kg(r.mass)}{kids > 0 && `；連同裝在上面的 ${kids} 個共 ${kg(massOf(doc, R, P, below).mass)}`}</p>
      {(() => { const b = bound(doc, id); return (b.fields.length > 0 || b.follows) && <p className="note">{b.follows && `跟著「${partById(doc, b.follows)?.name ?? b.follows}」左右對稱，這顆的位置與尺寸由對面那顆決定，欄位已停用。`}{b.fields.length > 0 && `由變數算式決定（欄位已停用）：${b.fields.join('、')}；要改請到「變數」分頁。`}</p>; })()}
      {/假設已經?整理成/.test(`${t.limits ?? ''}${plainOf(p.type).limits ?? ''}`) && <p className="abstract-note"><strong>這顆的接線是簡化過的。</strong>油門、點火、起動、轉速訊號在這裡假設已經整理成 ESP32 能直接接的腳位；真實世界不是這樣。真的要接，至少還要：電子節氣門（或油門伺服）與它的驅動板、點火線圈與點火驅動級（或原廠點火模組）、起動馬達繼電器、各迴路的保險絲與主繼電器、曲軸／凸輪位置感測器與訊號整形電路，以及 12 V 轉控制板電壓的電源。零件庫的「電源」「控制與感測」「引擎與傳動」群組已經有這些真實零件（保險絲、繼電器、噴油嘴、點火線圈、電子節氣門、起動馬達、曲軸／凸輪感測器、低邊驅動晶片等，都附規格書）；可以照它們自己接，但模擬器還不會驅動這套真實電氣。</p>}
      {/* 「這是什麼」「模擬沒有算到」預設展開，放在最上面 */}
      {(() => { const pl = plainOf(p.type), lim = pl.limits?.replace(/^(模擬沒有算到|沒有模擬到)：/, ''); return <>
        <Fold title={<><Icon name="details" size={16} decorative />這是什麼</>} open><p>{pl.desc}</p></Fold>
        {lim && <Fold title={<><Icon name="info" size={16} decorative />模擬沒有算到</>} open><p>{lim}</p></Fold>}
      </>; })()}
      <div className="chips">
        <button onClick={act.move}>貼到別處</button><button onClick={act.copy}>複製</button><button onClick={act.mirror}>左右鏡射</button><button onClick={act.focus}>看近一點</button>
        {r.pins.length > 0 && <button onClick={act.wires}>接線</button>}<button onClick={act.keep}>存成我的零件</button><button className="warn" onClick={act.remove}>刪除</button>
      </div>
      {j && j.type !== 'ball' && (
        <Fold title={`關節位置 ${num(+(q * ju!.k).toFixed(2))} ${ju!.unit}`} open>
          <input type="range" aria-label="關節位置" onPointerDown={() => { drags++; }} onKeyDown={() => { drags++; }} min={(j.range?.[0] ?? -Math.PI) * ju!.k} max={(j.range?.[1] ?? Math.PI) * ju!.k} step={j.type === 'slide' ? 0.5 : 1} value={q * ju!.k} onChange={(x) => change((d) => ({ ...d, pose: { ...d.pose, [id]: +x.target.value / ju!.k } }), `drag.slide${drags}`)} />
          <small>這也是測試開始時的位置。</small>
        </Fold>
      )}
      <JointMaker doc={doc} R={R} id={id} change={change} />
      <Fold title="安裝位置" open>
        <label className="pick"><span>裝在</span>
          <select value={p.parent ? `${p.parent.part}|${p.parent.frame}` : ''} onChange={(x) => { const [part, frame] = x.target.value.split('|'); change((d) => attach(d, id, part ? { part, frame } : null)); }}>
            <option value="">不裝在別的零件上</option>
            {p.parent && !(p.parent.frame in R.get(p.parent.part)!.frames) && <option value={`${p.parent.part}|${p.parent.frame}`}>{R.get(p.parent.part)!.part.name}・原點</option>}
            {doc.parts.filter((x) => !below.has(x.id)).map((x) => <optgroup key={x.id} label={x.name}>{Object.entries(R.get(x.id)!.frames).map(([k, f]) => <option key={k} value={`${x.id}|${k}`}>{x.name}・{frameText(f.label, f.moving)}</option>)}</optgroup>)}
          </select>
        </label>
        {P.get(id) && <><div className="grid3 world">
          {(['前後', '左右', '上下'] as const).map((k, i) => { const b = P.get(id)!.body; return <Num key={k} disabled={locked(`world.${'xyz'[i]}`) || locked(`pos.${'xyz'[i]}`)} label={k} unit="mm" value={+(b.pos[i] * 1000).toFixed(3)} onChange={(v) => change((d) => moveTo(d, id, { pos: b.pos.map((o, n) => (n === i ? v / 1000 : o)) as unknown as Vec3, rot: b.rot }), `world-${id}`)} />; })}
        </div>
        <small>上面是在整個場景裡的位置（前＋、左＋、上＋）。可以直接打數字，或打 +10、--10 做相對移動；按住欄名左右拖也能調。也可以在 3D 裡直接拖零件本體。</small></>}
        <details className="sub"><summary>相對安裝點的位置與角度（含旋轉）</summary>
        <div className="grid3">
          {(['x', 'y', 'z'] as const).map((k, i) => <Num key={k} disabled={locked(`pos.${k}`) || locked(`world.${k}`)} label={k} unit="mm" value={+(p.pos[i] * 1000).toFixed(4)} onChange={(v) => edit({ pos: p.pos.map((o, n) => (n === i ? v / 1000 : o)) as unknown as Vec3 }, 'pos')} />)}
          {(['繞 x', '繞 y', '繞 z'] as const).map((k, i) => <Num key={k} disabled={locked(`rot.${'xyz'[i]}`)} label={k} unit="°" value={+e[i].toFixed(3)} step={5} onChange={(v) => edit({ rot: fromEuler(e.map((o, n) => (n === i ? v : o)) as unknown as Vec3) }, 'rot')} />)}
        </div>
        <small>{p.parent ? `相對於「${R.get(p.parent.part)!.part.name}」的${frameOf(R.get(p.parent.part)!, p.parent.frame).label}；那個零件改尺寸時會跟著移動。` : 'x 往前、y 往左、z 往上。'}</small>
        </details>
        {!p.parent && <label className="check"><input type="checkbox" checked={!!p.fixed} onChange={(x) => edit({ fixed: x.target.checked || undefined })} />固定在世界上（機台底座、坡道、障礙物）</label>}
      </Fold>
      {(Object.keys(t.design).length > 0 || t.material) && (
        <Fold title="尺寸與材料" open>
          <div className="grid2">
            {Object.entries(t.design).map(([k, f]) => {
              const u = shown(f.unit), set = (v: number) => shape({ design: { ...p.design, [k]: v } }, k);
              if (f.options) return <label key={k} className="pick"><span>{f.label}</span><select value={r.d[k]} onChange={(x) => set(+x.target.value)}>{f.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>;
              return <Num key={k} disabled={locked(k)} label={f.label} unit={u.unit} value={+(r.d[k] * u.k).toPrecision(7)} min={f.min * u.k} max={f.max * u.k} onChange={(v) => set(v / u.k)} />;
            })}
            {t.material && <label className="pick"><span>材料</span><select value={p.material ?? t.material} onChange={(x) => edit({ material: x.target.value })}>{Object.entries(MATERIALS).map(([k, m]) => <option key={k} value={k}>{m.name}</option>)}</select></label>}
          </div>
          {t.shape === 'poly' && <PolyEditor poly={p.poly ?? DEFAULT_POLY} set={(poly, tag) => change((d) => patch(d, id, (x) => ({ ...x, poly })), tag)} />}
          {p.type === 'machined' && <><h3>加工（孔、槽、凹槽、倒角）</h3><Features poly={p.poly ?? DEFAULT_POLY} h={r.d.h} seg={r.d.seg} steps={r.d.steps} features={p.features ?? []} set={(features, tag) => change((d) => patch(d, id, (x) => ({ ...x, features })), tag)} /></>}
          {t.shape === 'mesh' && <StlPicker doc={doc} r={r} change={change} />}
        </Fold>
      )}
      <Fold title="規格數值與來源">
        {Object.entries(r.params).map(([k, v]) => <Spec key={k} r={r} k={k} v={v} change={change} />)}
      </Fold>
    </div>
  );
}

function Spec({ r, k, v, change }: { r: Resolved; k: string; v: Param; change: Change }) {
  const id = r.part.id, own = r.part.over?.[k], u = shown(v.unit, v.value), base = r.type.spec[k];
  const set = (x: Partial<NonNullable<typeof own>>) => change((d) => patch(d, id, (p) => ({ ...p, over: { ...p.over, [k]: { value: v.value, grade: 'D', source: '我的假設', date: today(), ...own, ...x } } })), `${id}.${k}`);
  const reset = () => change((d) => patch(d, id, (p) => { const { [k]: _, ...over } = p.over ?? {}; return { ...p, over }; }));
  return (
    <div className="spec">
      <div className="spec-main"><GradeBadge grade={v.grade} words /><Num label={v.label} unit={u.unit} value={+(v.value * u.k).toPrecision(6)} step={Math.abs(v.value * u.k) > 20 ? 1 : 0.1} onChange={(x) => set({ value: x / u.k })} /></div>
      {own ? (
        <div className="spec-own"><select aria-label="可信度" value={own.grade} onChange={(x) => set({ grade: x.target.value as Grade, date: today() })}>{Object.entries(GRADES).map(([g, l]) => <option key={g} value={g}>{l}</option>)}</select>
          <input aria-label="來源" placeholder="資料來源" value={own.source} onChange={(x) => set({ source: x.target.value })} /><button className="link" onClick={reset}>還原{base ? ` ${num(base.value * u.k)}` : ''}</button></div>
      ) : <small>{v.source}（{v.date}）{v.note && `。${v.note}`}</small>}
    </div>
  );
}

/** 每按下一次滑鼠換一個編號，整段拖曳只算一步復原 */
let drags = 0;
function PolyEditor({ poly, set }: { poly: Poly; set: (p: Poly, tag?: string) => void }) {
  const svg = useRef<SVGSVGElement>(null), [pick, setPick] = useState<number | null>(null), [span, setSpan] = useState<number | null>(null);
  const half = span ?? Math.max(0.02, ...poly.flat().map(Math.abs)) * 1.25, bad = polyProblem(poly);
  const at = (e: RP) => { const q = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.current!.getScreenCTM()!.inverse()), g = half > 0.3 ? 0.005 : 0.001; return [Math.round((q.x * half) / g) * g, Math.round((-q.y * half) / g) * g] as const; };
  return (
    <div className="poly">
      <svg ref={svg} viewBox="-1 -1 2 2" onPointerMove={(e) => { if (pick !== null && e.buttons) set(poly.map((p, i) => (i === pick ? at(e) : p)), `drag.poly${drags}`); }} onPointerUp={() => setSpan(null)}>
        <path d="M-1 0H1M0 -1V1" className="axis" />
        <polygon points={poly.map(([x, y]) => `${x / half},${-y / half}`).join(' ')} data-bad={bad || undefined} />
        {poly.map(([x, y], i) => { const n = poly[(i + 1) % poly.length], m = [(x + n[0]) / 2, (y + n[1]) / 2] as const; return <circle key={`m${i}`} className="mid" cx={m[0] / half} cy={-m[1] / half} r={0.028} onPointerDown={() => { setSpan(half); set([...poly.slice(0, i + 1), m, ...poly.slice(i + 1)], `drag.poly${++drags}`); setPick(i + 1); }}><title>在這裡加一點</title></circle>; })}
        {poly.map(([x, y], i) => <circle key={i} cx={x / half} cy={-y / half} r={0.045} data-on={pick === i || undefined} onPointerDown={(e) => { (e.target as Element).releasePointerCapture?.(e.pointerId); drags++; setSpan(half); setPick(i); }} />)}
      </svg>
      {pick !== null && poly[pick] && <div className="grid2">
        <Num label="點 x" unit="mm" value={+(poly[pick][0] * 1000).toFixed(3)} onChange={(v) => set(poly.map((p, i) => (i === pick ? [v / 1000, p[1]] : p)))} /><Num label="點 y" unit="mm" value={+(poly[pick][1] * 1000).toFixed(3)} onChange={(v) => set(poly.map((p, i) => (i === pick ? [p[0], v / 1000] : p)))} />
        <button disabled={poly.length <= 3} onClick={() => { set(poly.filter((_, i) => i !== pick)); setPick(null); }}>刪掉這一點</button></div>}
      <small>{bad ?? '拖圓點改外形，點邊線中間的小點可加點。右邊是 x、上面是 y。'}</small>
    </div>
  );
}

function StlPicker({ doc, r, change }: { doc: Doc; r: Resolved; change: Change }) {
  const [problem, setProblem] = useState('');
  const load = async (f: File) => {
    try {
      const tris = parseStl(await f.arrayBuffer());
      if (tris.length > 9 * 300000) throw new Error('三角形超過 30 萬個，請先在 CAD 裡減面');
      const key = `stl${Object.keys(doc.meshes).length + 1}_${Math.random().toString(36).slice(2, 7)}`;
      change((d) => reshape({ ...d, meshes: { ...d.meshes, [key]: { name: f.name, tris } } }, r.part.id, (p) => ({ ...p, mesh: key, name: p.name.startsWith('匯入 STL') ? f.name.replace(/\.stl$/i, '') : p.name })));
      setProblem('');
    } catch (e) { setProblem(e instanceof Error ? e.message : String(e)); }
  };
  const t = r.part.mesh ? doc.meshes[r.part.mesh] : null;
  return <div><label className="file">{t ? '換一個 STL 檔' : '選 STL 檔'}<input type="file" accept=".stl" onChange={(e) => { const f = e.target.files?.[0]; if (f) void load(f); e.target.value = ''; }} /></label>{t && <small>{t.name}，{t.tris.length / 9} 個三角形</small>}{problem && <p className="bad-text">{problem}</p>}</div>;
}
export const deg = (v: number) => +(v / DEG).toFixed(1);
