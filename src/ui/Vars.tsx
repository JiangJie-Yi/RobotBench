/** 變數表：用數字驅動設計。改一個變數，綁到它的尺寸、位置、左右對稱的零件一起變 */
import { useEffect, useMemo, useState } from 'react';
import { partById, type Doc } from '../core/doc.ts';
import { applyVars, bind, fieldOf, fieldsOf, fieldUnit, freeVarName, getVars, nameProblem, pairSubtrees, parse, renameVar, solveVars, UNITS, valueText, varKey, withVars, type Var, type VarError, type VarFields } from '../core/vars.ts';
import type { Change } from './Inspector.tsx';
import './vars.css';

interface Props {
  doc: Doc;
  change: Change;
  /** applyVars 回傳的錯誤 */
  errors: VarError[];
  /** 目前選取的零件；有選才會出現「綁定欄位」與「左右同步」 */
  sel?: readonly string[];
  select?: (ids: string[]) => void;
}
/** 改完變數表立刻重算，畫面馬上看到結果 */
const run = (d: Doc, f: Partial<VarFields>) => applyVars(withVars(d, f)).doc;
const UNIT_LIST = Object.entries(UNITS);
const shownSi = (si: number, unit: string) => { const u = UNITS[unit] ?? UNITS['']; return `${+(si / u.k).toPrecision(6)}${unit ? ` ${unit === 'deg' ? '°' : unit}` : ''}`; };

/** 打完按 Enter 或離開才生效，Esc 還原 */
function Text({ value, label, onCommit, wide, mono, placeholder }: { value: string; label: string; onCommit: (v: string) => void; wide?: boolean; mono?: boolean; placeholder?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => setDraft(null), [value]);
  const commit = () => { if (draft !== null && draft !== value) onCommit(draft); setDraft(null); };
  return <input className={`vt-in${wide ? ' vt-wide' : ''}${mono ? ' vt-mono' : ''}`} aria-label={label} placeholder={placeholder} value={draft ?? value} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setDraft(null); }} />;
}

export function Vars({ doc, change, errors, sel = [], select }: Props) {
  const [msg, setMsg] = useState('');
  const { vars, exprs, mirrors } = getVars(doc), solved = useMemo(() => solveVars(vars), [vars]);
  const byKey = useMemo(() => { const m = new Map<string, string[]>(); for (const e of errors) m.set(e.key, [...(m.get(e.key) ?? []), e.text]); return m; }, [errors]);
  const setVar = (i: number, v: Partial<Var>, tag?: string) => change((d) => run(d, { vars: getVars(d).vars.map((x, n) => (n === i ? { ...x, ...v } : x)) }), tag && `vars.${i}.${tag}`);
  const add = () => change((d) => run(d, { vars: [...getVars(d).vars, { name: freeVarName(d), value: 10, unit: 'mm', note: '' }] }));
  const remove = (i: number) => change((d) => run(d, { vars: getVars(d).vars.filter((_, n) => n !== i) }));
  const rename = (i: number, to: string) => {
    const from = vars[i].name, problem = nameProblem(to, vars.filter((_, n) => n !== i).map((v) => v.name));
    if (problem) { setMsg(`「${to}」不能當名稱：${problem}`); return; }
    setMsg('');
    change((d) => applyVars(renameVar(d, from, to)).doc);
  };
  const setValue = (i: number, text: string) => { const t = text.trim(), n = Number(t); setVar(i, { value: t !== '' && Number.isFinite(n) ? n : t }); };
  const other = errors.filter((e) => !e.key.startsWith('var:'));
  const partOfKey = (k: string) => (k.startsWith('mirror:') ? k.slice(7).split('>') : [k.slice(0, k.indexOf('.'))]).filter((id) => partById(doc, id));

  return (
    <div className="vt">
      <table className="vt-table">
        <thead><tr><th>名稱</th><th>值或算式</th><th>單位</th><th>說明</th><th aria-label="刪除" /></tr></thead>
        <tbody>
          {vars.map((v, i) => {
            const err = byKey.get(varKey(v.name)), got = solved.values.get(v.name);
            return [
              <tr key={`${i}a`} className={err ? 'vt-bad' : undefined}>
                <td><Text label="變數名稱" value={v.name} onCommit={(s) => rename(i, s.trim())} mono /></td>
                <td><Text label={`「${v.name}」的值`} value={String(v.value)} onCommit={(s) => setValue(i, s)} mono />{typeof v.value === 'string' && got && <small className="vt-got">= {shownSi(got.si, v.unit)}</small>}</td>
                <td><select className="vt-unit" aria-label={`「${v.name}」的單位`} value={v.unit} onChange={(e) => setVar(i, { unit: e.target.value })}>{UNIT_LIST.map(([k, u]) => <option key={k} value={k}>{u.label}</option>)}</select></td>
                <td><Text label={`「${v.name}」的說明`} value={v.note} onCommit={(s) => setVar(i, { note: s })} placeholder="這個數字是什麼、從哪來" /></td>
                <td><button className="vt-x" title="刪除這個變數" aria-label={`刪除「${v.name}」`} onClick={() => remove(i)}>×</button></td>
              </tr>,
              err && <tr key={`${i}b`} className="vt-err-row"><td colSpan={5} role="alert">{err.join('；')}</td></tr>,
            ];
          })}
        </tbody>
      </table>
      {msg && <small className="vt-bad-text" role="alert">{msg}</small>}
      {!vars.length && <small>還沒有變數。例如加一個 legLen = 43 mm，再把大腿、小腿的長度綁到它。</small>}
      <div className="vt-row"><button onClick={add}>加變數</button><small>算式裡可用 + - * /、括號、min max sqrt sin cos；沒寫單位的數字用這一列的單位，也可以寫 10mm、2cm、30deg。</small></div>

      {other.length > 0 && <ul className="vt-errors" aria-label="運算式與對稱的問題">
        {other.map((e, i) => { const ids = partOfKey(e.key); return <li key={i}>{select && ids.length ? <button className="link" onClick={() => select(ids)}>{label(doc, e.key)}</button> : <b>{label(doc, e.key)}</b>}：{e.text}</li>; })}
      </ul>}

      {sel.length === 1 && partById(doc, sel[0]) && <Bind doc={doc} id={sel[0]} change={change} byKey={byKey} />}
      {sel.length === 2 && partById(doc, sel[0]) && partById(doc, sel[1]) && <MirrorMaker doc={doc} a={sel[0]} b={sel[1]} change={change} />}

      {Object.keys(exprs).length > 0 && <details className="vt-list"><summary>綁了算式的欄位（{Object.keys(exprs).length}）</summary>
        <ul>{Object.entries(exprs).map(([k, s]) => <li key={k}><button className="link" onClick={() => select?.(partOfKey(k))}>{label(doc, k)}</button> = <code>{s}</code> <button className="vt-x" aria-label={`解除 ${k}`} title="解除，留住目前的值" onClick={() => change((d) => run(bind(d, k, ''), {}))}>×</button></li>)}</ul>
      </details>}
      {mirrors.length > 0 && <details className="vt-list"><summary>左右同步（{mirrors.length} 對）</summary>
        <ul>{mirrors.map((m) => <li key={m.b}><button className="link" onClick={() => select?.([m.a, m.b])}>{partById(doc, m.b)?.name ?? m.b} 跟著 {partById(doc, m.a)?.name ?? m.a}</button> <button className="vt-x" aria-label={`取消 ${m.b} 的對稱`} title="取消，留住目前的位置" onClick={() => change((d) => run(d, { mirrors: getVars(d).mirrors.filter((x) => x.b !== m.b) }))}>×</button></li>)}</ul>
      </details>}
    </div>
  );
}

/** 錯誤與清單上顯示的名稱：「左大腿・耳片高」 */
function label(doc: Doc, key: string) {
  if (key.startsWith('mirror:')) { const [a, b] = key.slice(7).split('>'); return `${partById(doc, b)?.name ?? b} 對稱 ${partById(doc, a)?.name ?? a}`; }
  const f = fieldOf(doc, key);
  if (typeof f === 'string') return key;
  return `${partById(doc, f.part)!.name}・${f.label}`;
}

/** 把選取零件的一個數值欄位綁到算式 */
function Bind({ doc, id, change, byKey }: { doc: Doc; id: string; change: Change; byKey: Map<string, string[]> }) {
  const fields = useMemo(() => fieldsOf(doc, id), [doc, id]), [pick, setPick] = useState(''), [text, setText] = useState<string | null>(null);
  const { exprs, mirrors } = getVars(doc), f = fields.find((x) => x.field === pick) ?? fields[0];
  if (!f) return null;
  const follows = mirrors.find((m) => m.b === id), cur = exprs[f.key], u = fieldUnit(f.si);
  const draft = text ?? cur ?? valueText(doc, f);
  let problem = '';
  try { parse(draft); } catch (e) { problem = (e as Error).message; }
  const save = () => { change((d) => run(bind(d, f.key, draft), {}), `vars.bind.${f.key}`); setText(null); };
  return (
    <section className="vt-box">
      <h3>綁定「{partById(doc, id)!.name}」的數值</h3>
      {follows ? <small>這顆跟著「{partById(doc, follows.a)?.name}」左右對稱，請改另一邊。</small> : <>
        <label className="vt-pick"><span>欄位</span>
          <select value={f.field} onChange={(e) => { setPick(e.target.value); setText(null); }}>
            {fields.map((x) => <option key={x.field} value={x.field}>{x.label}{exprs[x.key] ? '（已綁）' : ''}</option>)}
          </select>
        </label>
        <label className="vt-pick"><span>算式</span><input className="vt-in vt-wide vt-mono" aria-label="算式" value={draft} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !problem) save(); }} /><i>{u.name === 'deg' ? '°' : u.name}</i></label>
        {problem ? <small className="vt-bad-text">{problem}</small> : <small>{f.kind === 'world' ? '世界座標，全部關節歸零時。' : f.kind === 'pos' ? '相對安裝點的位置，裝在上面的零件會跟著。' : f.kind === 'rot' ? '相對安裝點的角度。' : '改尺寸時，裝在上面的零件跟著接點移動。'}數字的單位是 {u.name === 'deg' ? '度' : u.name || '沒有單位'}。</small>}
        {byKey.get(f.key)?.map((t, i) => <small key={i} className="vt-bad-text" role="alert">{t}</small>)}
        <div className="vt-row">
          <button disabled={!!problem} onClick={save}>{cur ? '更新' : '綁定'}</button>
          {cur && <button onClick={() => change((d) => run(bind(d, f.key, ''), {}))}>解除</button>}
        </div>
      </>}
    </section>
  );
}

/** 選兩顆零件：第二顆（連同裝在上面的）跟著第一顆左右對稱 */
function MirrorMaker({ doc, a, b, change }: { doc: Doc; a: string; b: string; change: Change }) {
  const pairs = useMemo(() => pairSubtrees(doc, a, b), [doc, a, b]), na = partById(doc, a)!.name, nb = partById(doc, b)!.name;
  const go = () => {
    if (typeof pairs === 'string') return;
    const bs = new Set(pairs.map((p) => p.b));
    change((d) => run(d, { mirrors: [...getVars(d).mirrors.filter((m) => !bs.has(m.b)), ...pairs] }), 'vars.mirror');
  };
  return (
    <section className="vt-box">
      <h3>左右同步</h3>
      {typeof pairs === 'string' ? <small className="vt-bad-text">{pairs}</small> : <>
        <small>「{nb}」{pairs.length > 1 && `和裝在上面的 ${pairs.length - 1} 個零件`}會跟著「{na}」：位置左右鏡射，尺寸照抄，轉動範圍反號。之後只要改「{na}」那一邊。</small>
        <div className="vt-row"><button onClick={go}>讓「{nb}」跟著「{na}」</button></div>
      </>}
    </section>
  );
}
