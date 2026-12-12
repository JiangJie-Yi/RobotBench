/**
 * 結構樹：依子系統（左腿、右臂、軀幹…）或依零件樹看零件。
 * 可以搜尋、摺疊、隱藏、隔離、多選（Ctrl 加選、Shift 連選），也可以建自己的群組。
 * 只透過 props 讀資料、用回呼改東西；隱藏與隔離由 3D 那邊執行。
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { childrenOf, type Doc, type ResolvedMap } from '../core/doc.ts';
import { addGroup, addToGroup, between, customGroups, dropFromGroup, freeName, groupMass, matches, partMass, removeGroup, renameGroup, subsystems, toggleHidden, withAncestors } from '../core/groups.ts';
import { kg } from './format.ts';
import type { Change } from './Inspector.tsx';
import './tree.css';
import { Icon, PartIcon } from './icons.tsx';

export interface TreeProps {
  doc: Doc;
  R: ResolvedMap;
  selected: readonly string[];
  /** additive 為 false：選取換成 ids；true：ids 全都已選就取消，否則加進去 */
  select: (ids: string[], additive: boolean) => void;
  hidden: ReadonlySet<string>;
  setHidden: (s: Set<string>) => void;
  /** 只顯示這些零件；null 恢復全部 */
  isolate: (ids: string[] | null) => void;
  /** 目前隔離的零件；有給就以它為準，沒給就用元件自己記的 */
  isolated?: readonly string[] | null;
  change: Change;
}
type View = 'sub' | 'tree';
const VIEW_KEY = 'robotbench.tree.view';
const loadView = (): View => { try { return localStorage.getItem(VIEW_KEY) === 'tree' ? 'tree' : 'sub'; } catch { return 'sub'; } };

const Eye = ({ off }: { off: boolean }) => (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M1 8s2.6-4.5 7-4.5S15 8 15 8s-2.6 4.5-7 4.5S1 8 1 8z" fill="none" stroke="currentColor" strokeWidth="1.3" />{off ? <path d="M2.5 13.5l11-11" stroke="currentColor" strokeWidth="1.4" /> : <circle cx="8" cy="8" r="2.2" fill="currentColor" />}</svg>
);
const Target = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.3" /><circle cx="8" cy="8" r="2" fill="currentColor" /></svg>
);

export function Tree({ doc, R, selected, select, hidden, setHidden, isolate, isolated, change }: TreeProps) {
  const [view, setViewState] = useState<View>(loadView), [q, setQ] = useState('');
  const auto = useMemo(() => subsystems(doc, R), [doc, R]), mine = useMemo(() => customGroups(doc), [doc]);
  const small = doc.parts.length <= 15;
  /** 子系統檢視：打開的群組；零件樹檢視：收起來的零件 */
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(small ? auto.map((g) => `a:${g.key}`) : [])), [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  const [own, setOwn] = useState<{ label: string; ids: string[] } | null>(null);
  const [edit, setEdit] = useState<{ i: number; text: string } | null>(null);
  const anchor = useRef<string | null>(null), picked = useRef<ReadonlySet<string>>(new Set()), box = useRef<HTMLDivElement>(null);
  const sel = useMemo(() => new Set(selected), [selected]);
  const names = useMemo(() => new Map(doc.parts.map((p) => [p.id, p])), [doc]);

  const setView = (v: View) => { setViewState(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* 無痕模式 */ } };
  const words = q.trim(), hits = useMemo(() => (words ? matches(doc, R, words) : null), [doc, R, words]);
  const shown = useMemo(() => (hits ? withAncestors(doc, hits) : null), [doc, hits]);
  const iso = isolated !== undefined ? (isolated ? { label: own && sameIds(own.ids, isolated) ? own.label : `${isolated.length} 個零件`, ids: [...isolated] } : null) : own;
  const hiddenCount = doc.parts.filter((p) => hidden.has(p.id)).length;

  // 從 3D 選到的零件：打開它所在的群組或上層，並捲到看得見
  const last = selected.at(-1);
  useEffect(() => {
    if (!last || !names.has(last)) return;
    // 在樹上點的就不用再展開
    if (!picked.current.has(last)) {
      if (view === 'sub') { const g = auto.find((x) => x.ids.includes(last)); if (g) setOpen((s) => (s.has(`a:${g.key}`) ? s : new Set([...s, `a:${g.key}`]))); }
      else { const up = withAncestors(doc, [last]); up.delete(last); setShut((s) => ([...up].some((x) => s.has(x)) ? new Set([...s].filter((x) => !up.has(x))) : s)); }
    }
    const t = requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(last)}"]`)?.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(t);
  }, [last, view]); // eslint-disable-line react-hooks/exhaustive-deps

  // 畫面上零件列的順序，給 Shift 連選用
  const order: string[] = [];
  const pick = (e: MouseEvent, id: string) => {
    const add = e.ctrlKey || e.metaKey;
    if (e.shiftKey && anchor.current) { const ids = between(order, anchor.current, id); picked.current = new Set(ids); select(ids, add); return; }
    anchor.current = id; picked.current = new Set([id]);
    select([id], add);
  };
  const pickAll = (e: MouseEvent, ids: string[]) => { picked.current = new Set(ids); anchor.current = ids[0] ?? null; select(ids, e.ctrlKey || e.metaKey || e.shiftKey); };
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (!n.delete(k)) n.add(k); return n; });
  const doIsolate = (label: string, ids: string[]) => {
    if (iso && sameIds(iso.ids, ids)) { setOwn(null); isolate(null); return; }
    setOwn({ label, ids }); isolate(ids);
  };
  const endIso = () => { setOwn(null); isolate(null); };

  const tools = (label: string, ids: string[]) => {
    const off = ids.length > 0 && ids.every((x) => hidden.has(x)), on = !!iso && sameIds(iso.ids, ids);
    return (
      <span className="rt-tools">
        <button className="rt-icon" aria-pressed={on} title={on ? '取消隔離，全部顯示' : `只顯示「${label}」`} aria-label={on ? '取消隔離' : `隔離「${label}」`} onClick={(e) => { e.stopPropagation(); doIsolate(label, ids); }}><Target /></button>
        <button className="rt-icon" data-off={off || undefined} title={off ? '顯示' : '隱藏'} aria-label={`${off ? '顯示' : '隱藏'}「${label}」`} onClick={(e) => { e.stopPropagation(); setHidden(toggleHidden(hidden, ids)); }}><Eye off={off} /></button>
      </span>
    );
  };

  /** 一列零件；depth 只在零件樹檢視用 */
  const partRow = (id: string, o: { depth?: number; fold?: ReactNode; drop?: () => void; key?: string; children?: ReactNode } = {}) => {
    const p = names.get(id);
    if (!p) return null;
    order.push(id);
    const r = R.get(id), kids = o.depth !== undefined ? childrenOf(doc, id) : [], sub = kids.length ? subtreeMass(doc, R, id) : 0;
    const miss = hits && !hits.has(id);
    return (
      <li key={o.key ?? id} role="treeitem" aria-selected={sel.has(id)}>
        <div className="rt-row" data-row={id} data-on={sel.has(id) || undefined} data-hidden={hidden.has(id) || undefined} data-miss={miss || undefined} style={o.depth ? { paddingLeft: Math.min(o.depth, 10) * 12 } : undefined}>
          {o.fold ?? <span className="rt-fold" />}
          <button className="rt-name" onClick={(e) => pick(e, id)} title={`${p.name}（${r?.type.name ?? p.type}）${sub ? `，連同裝在上面的共 ${kg(sub)}` : ''}`}>
            <PartIcon type={p.type} size={16} decorative />
            <span className="rt-label">{hits ? mark(p.name, words) : p.name}{p.fixed && <em>（固定）</em>}</span>
            <span className="rt-kind">{r?.type.name ?? p.type}</span>
          </button>
          <span className="rt-mass">{kg(partMass(R, id))}</span>
          {tools(p.name, [id])}
          {o.drop && <button className="rt-icon" title="從群組拿掉" aria-label={`把「${p.name}」從群組拿掉`} onClick={o.drop}><Icon name="close" size={14} decorative /></button>}
        </div>
        {o.children}
      </li>
    );
  };

  /** 群組標題列：點名稱摺疊或展開 */
  const head = (k: string, label: ReactNode, text: string, ids: string[], extra?: ReactNode, editor?: ReactNode) => {
    const isOpen = !!hits || open.has(k), n = hits ? ids.filter((x) => hits.has(x)).length : ids.length;
    return (
      <div className="rt-head" data-hidden={(ids.length > 0 && ids.every((x) => hidden.has(x))) || undefined} data-on={(ids.length > 0 && ids.every((x) => sel.has(x))) || undefined}>
        {editor ?? <button className="rt-name" aria-expanded={isOpen} onClick={() => !hits && toggle(k)}>
          <span className="rt-caret" aria-hidden="true"><Icon name={isOpen ? 'collapse' : 'expand'} size={14} decorative /></span>
          <span className="rt-label">{label}</span>
          <span className="rt-count">{hits ? `${n}／${ids.length}` : ids.length}</span>
        </button>}
        <span className="rt-mass" title="這組的總重">{kg(groupMass(R, ids))}</span>
        <button className="rt-icon rt-all" title="選取這一組的全部零件（Ctrl 加選）" aria-label={`選取「${text}」全部`} disabled={!ids.length} onClick={(e) => pickAll(e, ids)}>全選</button>
        {tools(text, ids)}
        {extra}
      </div>
    );
  };

  const group = (k: string, label: ReactNode, text: string, ids: string[], o: { extra?: ReactNode; drop?: (id: string) => void; editor?: ReactNode } = {}) => {
    if (hits && !ids.some((x) => hits.has(x))) return null;
    const isOpen = !!hits || open.has(k);
    return (
      <li key={k} className="rt-group" role="treeitem" aria-expanded={isOpen}>
        {head(k, label, text, ids, o.extra, o.editor)}
        {isOpen && (ids.length ? <ul role="group">{ids.filter((x) => !hits || hits.has(x)).map((x) => partRow(x, { key: `${k}/${x}`, drop: o.drop && (() => o.drop!(x)) }))}</ul> : <p className="rt-empty">還沒有零件。選好零件後按「加入選取的」。</p>)}
      </li>
    );
  };

  // 自訂群組
  const newGroup = () => { const name = freeName(doc); change((d) => addGroup(d, name, selected)); setEdit({ i: mine.length, text: name }); setOpen((s) => new Set([...s, `c:${mine.length}`])); };
  const commitName = () => { if (edit) change((d) => renameGroup(d, edit.i, edit.text)); setEdit(null); };
  const custom = mine.map((g, i) => {
    const editor = edit?.i === i
      ? <input className="rt-rename" autoFocus value={edit.text} aria-label="群組名稱" onFocus={(e) => e.target.select()} onChange={(e) => setEdit({ i, text: e.target.value })} onBlur={commitName} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commitName(); if (e.key === 'Escape') setEdit(null); }} />
      : undefined;
    const extra = (
      <span className="rt-tools rt-mine">
        {selected.length > 0 && <button className="rt-icon" title="把選取的零件加進這個群組" aria-label={`把選取的零件加進「${g.name}」`} onClick={() => change((d) => addToGroup(d, i, selected))}><Icon name="add" size={14} decorative /></button>}
        <button className="rt-icon" title="改名" aria-label={`改名「${g.name}」`} onClick={() => setEdit({ i, text: g.name })}><Icon name="rename" size={14} decorative /></button>
        <button className="rt-icon rt-warn" title="刪除群組（零件不會被刪）" aria-label={`刪除群組「${g.name}」`} onClick={() => confirm(`刪除群組「${g.name}」？裡面的零件不會被刪掉。`) && change((d) => removeGroup(d, i))}><Icon name="remove" size={14} decorative /></button>
      </span>
    );
    return group(`c:${i}`, <span onDoubleClick={() => setEdit({ i, text: g.name })}>{g.name}</span>, g.name, g.ids, { extra, editor, drop: (id) => change((d) => dropFromGroup(d, i, [id])) });
  });

  // 零件樹
  const treeRow = (id: string, depth: number): ReactNode => {
    if (shown && !shown.has(id)) return null;
    const kids = childrenOf(doc, id).filter((k) => !shown || shown.has(k.id)), closed = !shown && shut.has(id);
    const fold = kids.length ? (
      <button className="rt-fold" aria-label={closed ? '展開' : '收合'} aria-expanded={!closed} onClick={() => setShut((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; })}><Icon name={closed ? 'expand' : 'collapse'} size={14} decorative /></button>
    ) : undefined;
    return partRow(id, { depth, fold, children: !closed && kids.length > 0 && <ul role="group">{kids.map((k) => treeRow(k.id, depth + 1))}</ul> });
  };
  const allShut = () => setShut(new Set(doc.parts.filter((p) => childrenOf(doc, p.id).length).map((p) => p.id)));

  if (!doc.parts.length) return <div className="rt"><p className="rt-empty">還沒有零件。到「零件庫」挑一個，放到地面上。</p></div>;

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') setQ('');
    if (e.key === 'Enter' && hits?.size) { picked.current = hits; select([...hits], e.ctrlKey || e.metaKey); }
  };
  const body = view === 'sub'
    ? <>
        {(mine.length > 0 || !hits) && <li className="rt-section" role="presentation"><span>我的群組</span><button className="rt-add" onClick={newGroup} title={selected.length ? `用選取的 ${selected.length} 個零件建立群組` : '建立空的群組'}>＋ {selected.length ? `用選取的 ${selected.length} 個建群組` : '新群組'}</button></li>}
        {custom}
        <li className="rt-section" role="presentation"><span>自動分組</span></li>
        {auto.map((g) => group(`a:${g.key}`, g.name, g.name, g.ids))}
      </>
    : childrenOf(doc, null).map((p) => treeRow(p.id, 0));

  return (
    <div className="rt" ref={box}>
      <div className="rt-top">
        <input type="search" className="rt-search" placeholder="找零件：名稱或種類，例如 膝、伺服" aria-label="搜尋零件" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onSearchKey} />
        <div className="rt-views" role="radiogroup" aria-label="檢視方式">
          <button role="radio" aria-checked={view === 'sub'} onClick={() => setView('sub')}>依子系統</button>
          <button role="radio" aria-checked={view === 'tree'} onClick={() => setView('tree')}>依零件樹</button>
        </div>
        <div className="rt-bar">
          {view === 'sub'
            ? <><button onClick={() => setOpen(new Set([...auto.map((g) => `a:${g.key}`), ...mine.map((_, i) => `c:${i}`)]))}>全部展開</button><button onClick={() => setOpen(new Set())}>全部收合</button></>
            : <><button onClick={() => setShut(new Set())}>全部展開</button><button onClick={allShut}>全部收合</button></>}
          <span className="rt-total">{doc.parts.length} 個零件・{kg(groupMass(R, doc.parts.map((p) => p.id)))}</span>
        </div>
        {hits && <p className="rt-note" role="status">{hits.size ? <>找到 {hits.size} 個。按 Enter 全部選取，Esc 清除。</> : '找不到。試試零件種類，例如「伺服」「板」。'}</p>}
        {iso && <p className="rt-note rt-iso" role="status">只顯示「{iso.label}」<button className="rt-link" onClick={endIso}>全部顯示</button></p>}
        {hiddenCount > 0 && <p className="rt-note" role="status">隱藏了 {hiddenCount} 個零件<button className="rt-link" onClick={() => setHidden(new Set())}>全部顯示</button></p>}
      </div>
      <ul className="rt-list" role="tree" aria-multiselectable="true" aria-label="機器人結構">{body}</ul>
      <p className="rt-help">點一下選取；Ctrl 加選、Shift 連選。<Target /> 只顯示這些，<Eye off={false} /> 隱藏。</p>
    </div>
  );
}

function sameIds(a: readonly string[], b: readonly string[]) {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
}
function subtreeMass(doc: Doc, R: ResolvedMap, id: string) {
  const out = [id];
  for (let i = 0; i < out.length; i++) for (const c of childrenOf(doc, out[i])) out.push(c.id);
  return groupMass(R, out);
}
/** 把搜尋字標出來 */
function mark(text: string, q: string): ReactNode {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean), low = text.toLowerCase();
  const on = new Array<boolean>(text.length).fill(false);
  for (const w of words) for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, i + 1)) for (let j = 0; j < w.length; j++) on[i + j] = true;
  const out: ReactNode[] = [];
  for (let i = 0; i < text.length;) { let j = i; while (j < text.length && on[j] === on[i]) j++; out.push(on[i] ? <mark key={i}>{text.slice(i, j)}</mark> : text.slice(i, j)); i = j; }
  return out;
}
