import { useMemo, useState } from 'react';
import { insight } from '../core/insight.ts';
import type { Vec3 } from '../core/math.ts';
import { Insight } from './Insight.tsx';
import { frameText } from './plain.ts';
import { ToneIcon, toneOf } from './icons.tsx';
import type { Finding } from '../core/checks.ts';
import { boundsOf, massOf, robotParts, type At, type Doc, type Link, type LinkKind, type Placed, type ResolvedMap } from '../core/doc.ts';
import { addLink } from '../core/edit.ts';
import { driveRatio, gearRatio } from '../core/compile.ts';
import { Fold, Num } from './fields.tsx';
import { kg, mmOf, num } from './format.ts';
import type { Change } from './Inspector.tsx';
import { StrengthTable } from './Strength.tsx';
import { TerrainAdder } from './Terrain.tsx';

interface Props { doc: Doc; R: ResolvedMap; P: Map<string, Placed>; change: Change; findings: readonly Finding[]; checking: boolean; select: (ids: string[]) => void; fix: (f: Finding) => void; say: (s: string) => void; focus: (at: Vec3) => void }
export function Overview({ doc, R, P, change, findings, checking, select, fix, say, focus }: Props) {
  const ids = robotParts(doc, R);
  // 判讀：會不會倒、爬不爬得上、馬達夠不夠力、電池撐多久（測試時不算，省時間）
  const items = useMemo(() => (checking || !doc.parts.length ? [] : insight(doc, R, P, findings)), [doc, R, P, findings, checking]);
  const m = massOf(doc, R, P, ids), b = ids.length ? boundsOf(doc, R, P, ids) : null;
  return (
    <div>
      {b && <dl className="nums small"><div><dt>總重</dt><dd>{kg(m.mass)}</dd></div><div><dt>重心高</dt><dd>{mmOf(m.com[2])}</dd></div><div className="full"><dt>長 × 寬 × 高</dt><dd>{[0, 1, 2].map((i) => mmOf(b.max[i] - b.min[i])).join(' × ')}</dd></div></dl>}
      {items.length > 0 && <Insight items={items} select={select} focus={focus} />}
      <Checks findings={findings} checking={checking} select={select} fix={fix} empty={!doc.parts.length} />
      {!checking && <StrengthTable doc={doc} R={R} P={P} select={select} />}
      <Fold title={`連接（${doc.links.length}）`} open={doc.links.length > 0}><Links doc={doc} R={R} change={change} select={select} /></Fold>
      <Fold title="測試場地"><TerrainAdder doc={doc} change={change} say={say} /></Fold>
      <Fold title="環境">
        <Num label="空氣阻力面積 Cd·A" unit="m²" step={0.05} min={0} max={50} value={doc.env.cda} onChange={(v) => change((d) => ({ ...d, env: { ...d.env, cda: v } }))} />
        <small>0 代表不算空氣阻力。小機器人可以忽略，車速超過約 10 m/s 就要填。</small>
        <Num label="重心組裝誤差（標準差）" unit="mm" step={0.5} min={0} max={50} value={+(doc.env.comSigma * 1000).toFixed(3)} onChange={(v) => change((d) => ({ ...d, env: { ...d.env, comSigma: v / 1000 } }))} />
        <Num label="環境溫度" unit="°C" step={1} min={-40} max={80} value={doc.env.ambient} onChange={(v) => change((d) => ({ ...d, env: { ...d.env, ambient: v } }))} />
        <small>馬達、伺服、驅動板、電池都從這個溫度開始升溫。</small>
      </Fold>
    </div>
  );
}
export function Checks({ findings, checking, select, fix, empty }: Pick<Props, 'findings' | 'checking' | 'select' | 'fix'> & { empty: boolean }) {
  if (empty) return <p>從左邊的零件庫挑零件，移到畫面上點一下就放好。零件碰到別的零件會自動貼合。</p>;
  const bad = findings.filter((f) => f.level !== 'info').length;
  return (
    <div className="verdict" data-ready={!bad || undefined}>
      <strong><ToneIcon tone={bad ? (findings.some((f) => f.level === 'bad') ? 'bad' : 'warn') : 'good'} decorative /> {bad ? `設計檢查：${bad} 項要看` : checking ? '設計檢查中' : '設計檢查沒有發現問題'}</strong>
      <ul className="findings">{findings.map((f, i) => <li key={i} data-level={f.level}><ToneIcon tone={toneOf(f.level)} size={16} /><button className="link" onClick={() => select(f.parts)}>{f.text}</button>{f.fix && <button onClick={() => fix(f)}>{f.fix === 'ground' ? '放到地面' : '允許重疊'}</button>}</li>)}</ul>
      <small>不檢查：動作時的結構受力、疲勞、螺絲孔位。結構只算靜止重量，線材用估計電流。</small>
    </div>
  );
}

const KINDS: Record<LinkKind, string> = { gear: '齒輪或皮帶連動', drive: '引擎傳動', fuel: '供油', spring: '彈簧與阻尼', pin: '封閉連桿（接合兩點）' };
export function Links({ doc, R, change, select }: Pick<Props, 'doc' | 'R' | 'change' | 'select'>) {
  const [kind, setKind] = useState<LinkKind | ''>('');
  const name = (id: string) => R.get(id)?.part.name ?? '？', drop = (id: string) => change((d) => ({ ...d, links: d.links.filter((l) => l.id !== id) })), set = (id: string, x: object) => change((d) => ({ ...d, links: d.links.map((l) => (l.id === id ? ({ ...l, ...x } as Link) : l)) }), id);
  return (
    <div className="links">
      {doc.links.map((l) => {
        const g = l.kind === 'gear' ? gearRatio(doc, R, l) : null, parts = l.kind === 'gear' ? [l.a, l.b] : l.kind === 'pin' || l.kind === 'spring' ? [l.a.part, l.b.part] : l.kind === 'drive' ? [l.engine, l.gearbox, ...l.outputs] : [l.engine, l.tank];
        return (
          <div key={l.id} className="picked">
            <button className="link" onClick={() => select(parts)}>{KINDS[l.kind]}：{parts.map(name).join('、')}</button>
            {l.kind === 'gear' && <small>{g ? `轉速比 ${num(Math.abs(1 / g.k))}:1，${g.k < 0 ? '反向' : '同向'}` : '設定無效'}</small>}
            {l.kind === 'drive' && <><small>{driveRatio(doc, R, l) ? `終傳比 ${num(driveRatio(doc, R, l)!.final)}${l.diff ? '（差速器）' : ''}` : '設定無效'}</small><label className="check"><input type="checkbox" checked={l.reverse} onChange={(e) => set(l.id, { reverse: e.target.checked })} />輸出反向</label></>}
            {l.kind === 'spring' && <div className="grid2"><Num label="彈簧" unit="N/m" value={l.k} min={0} onChange={(k) => set(l.id, { k })} /><Num label="阻尼" unit="N·s/m" value={l.c} min={0} onChange={(c) => set(l.id, { c })} /><Num label="自然長度" unit="mm" value={+(l.rest * 1000).toFixed(3)} min={0} onChange={(v) => set(l.id, { rest: v / 1000 })} /></div>}
            {l.kind === 'pin' && <label className="check"><input type="checkbox" checked={l.weld} onChange={(e) => set(l.id, { weld: e.target.checked })} />連方向也鎖住</label>}
            <button className="link" onClick={() => drop(l.id)}>移除</button>
          </div>
        );
      })}
      <label className="pick"><span>新增</span><select value={kind} onChange={(e) => setKind(e.target.value as LinkKind | '')}><option value="">選擇連接方式</option>{Object.entries(KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      {kind && <NewLink key={kind} kind={kind} doc={doc} R={R} add={(l) => { change((d) => addLink(d, l)); setKind(''); }} />}
    </div>
  );
}
type New = Parameters<typeof addLink>[1];
function NewLink({ kind, doc, R, add }: { kind: LinkKind; doc: Doc; R: ResolvedMap; add: (l: New) => void }) {
  const [v, setV] = useState<Record<string, string>>({});
  const list = (f: (id: string) => boolean) => doc.parts.filter((p) => f(p.id)), dev = (d: string) => (id: string) => R.get(id)!.type.device === d;
  const part = (k: string, label: string, f: (id: string) => boolean, none = '選擇零件') => <label className="pick"><span>{label}</span><select value={v[k] ?? ''} onChange={(e) => setV({ ...v, [k]: e.target.value })}><option value="">{none}</option>{list(f).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>;
  const point = (k: string, label: string) => <label className="pick"><span>{label}</span><select value={v[k] ?? ''} onChange={(e) => setV({ ...v, [k]: e.target.value })}><option value="">選擇接點</option>{doc.parts.map((p) => <optgroup key={p.id} label={p.name}>{Object.entries(R.get(p.id)!.frames).map(([f, x]) => <option key={f} value={`${p.id}|${f}`}>{p.name}・{frameText(x.label, x.moving)}</option>)}</optgroup>)}</select></label>;
  const at = (s?: string): At | null => { const [p, f] = (s ?? '').split('|'); return p ? { part: p, frame: f } : null; };
  const a = at(v.a), b = at(v.b), type = (id?: string) => (id ? R.get(id)?.part.type : undefined);
  const hinge = (id: string) => R.get(id)!.joint?.type === 'hinge' && !['engine'].includes(R.get(id)!.type.device ?? '');
  let made: New | null = null;
  if (kind === 'gear' && v.a && v.b && v.a !== v.b && type(v.a) === type(v.b)) made = { kind, a: v.a, b: v.b, belt: type(v.a) === 'pulley' };
  if (kind === 'drive' && v.engine && v.gearbox && v.o1 && v.o1 !== v.o2) made = { kind, engine: v.engine, gearbox: v.gearbox, diff: v.diff || null, outputs: [v.o1, ...(v.o2 ? [v.o2] : [])], reverse: false };
  if (kind === 'fuel' && v.engine && v.tank) made = { kind, engine: v.engine, tank: v.tank };
  if (kind === 'spring' && a && b && a.part !== b.part) made = { kind, a, b, k: 500, c: 5, rest: 0.1 };
  if (kind === 'pin' && a && b && a.part !== b.part) made = { kind, a, b, weld: false };
  return (
    <div className="picked">
      {kind === 'gear' && <>{part('a', '第一顆', (id) => ['gear', 'pulley'].includes(type(id)!))}{part('b', '第二顆', (id) => ['gear', 'pulley'].includes(type(id)!))}<small>兩顆要同一種：齒輪配齒輪（反向），皮帶輪配皮帶輪（同向）。</small></>}
      {kind === 'drive' && <>{part('engine', '引擎', dev('engine'))}{part('gearbox', '變速箱', dev('gearbox'))}{part('diff', '差速器', (id) => type(id) === 'diff', '不用')}{part('o1', '輸出軸', hinge)}{part('o2', '另一個輸出軸', hinge, '只有一個')}<small>接兩個輸出軸時等於開放式差速器，兩邊扭力相同。傳動軸的重量與慣量沒有計入。</small></>}
      {kind === 'fuel' && <>{part('engine', '引擎', dev('engine'))}{part('tank', '油箱', (id) => type(id) === 'tank')}</>}
      {(kind === 'spring' || kind === 'pin') && <>{point('a', '一端')}{point('b', '另一端')}</>}
      <button className="primary" disabled={!made} onClick={() => made && add(made)}>加上</button>
    </div>
  );
}
