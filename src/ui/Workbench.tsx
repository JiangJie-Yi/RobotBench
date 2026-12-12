import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { basicSetup, EditorView } from 'codemirror';
import { oneDark } from '@codemirror/theme-one-dark';
import { designChecks, type Clash, type Finding } from '../core/checks.ts';
import { analyze, fullLabel } from '../core/circuit.ts';
import { compile } from '../core/compile.ts';
import { boundsOf, BUILT_IN, massOf, partById, placeAll, resolveAll, robotParts, rootOf, sameWire, subtree, TYPES, type Doc, type Wire } from '../core/doc.ts';
import { installParts, partMeshes, type PartSpecJson } from '../core/partSchema.ts';
import { deleteForgePart, loadForgeParts, PartForge, saveForgePart } from './PartForge.tsx';
import { mul } from '../core/math.ts';
import { addPart, attach, duplicate, extract, insert, mateFaces, mirror, mountOn, moveTo, patch, removeParts, withSubtrees, type Chunk } from '../core/edit.ts';
import { pinout } from '../core/pinout.ts';
import { plainRoutes, type Route } from '../core/routes.ts';
import type { Channel, HeatStat, PartStat } from '../core/sim.ts';
import type { FromWorker, ToWorker } from '../worker.ts';
import { Batch } from './Batch.tsx';
import { Bom } from './Bom.tsx';
import { Diagram } from './Diagram.tsx';
import { Num } from './fields.tsx';
import { FileMenu } from './FileMenu.tsx';
import { kg } from './format.ts';
import { Inspector } from './Inspector.tsx';
import { Library } from './Library.tsx';
import { Tree } from './Tree.tsx';
import { Icon, MODE_ICON, THEME_ICON, TOOL_ICON } from './icons.tsx';
import { Vars } from './Vars.tsx';
import { applyVars } from '../core/vars.ts';
import { Live, type History } from './Live.tsx';
import { newWorker } from './newWorker.ts';
import { Links, Overview } from './Overview.tsx';
import { deleteChunk, freshId, listChunks, saveChunk, saveDoc, setCurrent, type SavedChunk } from './store.ts';
import { useDoc } from './useDoc.ts';
import { useCpp } from '../arduino/useCpp.ts';
// 程式區的標題列（語言切換）只在「程式與測試」模式出現，進到那個模式才載入
const CodeBar = lazy(() => import('./LangSwitch.tsx').then((m) => ({ default: m.CodeBar })));
import { Viewport, type Item, type Mode, type Tool, type ViewEvents } from './Viewport.ts';
import { WireSide } from './WireSide.tsx';

type Status = 'idle' | 'loading' | 'running';
interface Checked { clashes: Clash[]; routes: Map<string, Route>; error: string | null }
const MODES: Record<Mode, string> = { design: '設計', wire: '接線', test: '程式與測試' };
const typing = (e: KeyboardEvent) => !!(e.target as HTMLElement).closest?.('input:not([type=range]):not([type=checkbox]), textarea, select, .cm-editor, dialog');

type Theme = 'auto' | 'light' | 'dark';
const THEME_NEXT: Record<Theme, Theme> = { auto: 'light', light: 'dark', dark: 'auto' }, THEME_WORD: Record<Theme, string> = { auto: '跟著系統', light: '淺色', dark: '深色' };
const PROGRAM_HINT_MARK = '附有控制程式', PROGRAM_HINT = (n: number) => `這台${PROGRAM_HINT_MARK}（${n} 行），在上方「程式與測試」分頁。`;
export function Workbench({ first }: { first: { id: string; doc: Doc; note: string | null } }) {
  const { doc, change, undo, redo, program, code, open: openDoc, canUndo, canRedo } = useDoc(first.doc);
  const [id, setId] = useState(first.id), [mode, setMode] = useState<Mode>('design'), [tool, setTool] = useState<Tool>('move'), [sel, setSel] = useState<string[]>([]);
  const [left, setLeft] = useState<'library' | 'tree'>('library'), [side, setSide] = useState<'main' | 'batch' | 'bom' | 'vars'>('main'), [hidden, setHidden] = useState<Set<string>>(new Set()), [isolated, setIsolated] = useState<string[] | null>(null), [plan2d, setPlan2d] = useState(false);
  const [placing, setPlacing] = useState<Item | null>(null), [snap, setSnap] = useState({ mm: 5, deg: 15 }), [mating, setMating] = useState({ how: 'flush' as 'flush' | 'align', gap: 0, mount: true, first: false }), [showWires, setShowWires] = useState(true), [magnet, setMagnet] = useState({ on: true, mount: true });
  const [from, setFrom] = useState<string | null>(null), [picked, setPicked] = useState<Wire | null>(null), [hint, setHint] = useState<string[]>([]);
  const [toast, setToast] = useState<string | null>(first.note), [chunks, setChunks] = useState<SavedChunk[]>([]), [checked, setChecked] = useState<Checked>({ clashes: [], routes: new Map(), error: null }), [checking, setChecking] = useState(true);
  const [status, setStatus] = useState<Status>('idle'), [log, setLog] = useState<{ text: string; bad: boolean }[]>([]), [channels, setChannels] = useState<Channel[]>([]), [frame, setFrame] = useState<{ t: number; values: number[]; failed: boolean } | null>(null), [stats, setStats] = useState<PartStat[]>([]), [heat, setHeat] = useState<HeatStat[]>([]);
  const [push, setPush] = useState<{ force: number | null; dir: number; whole: boolean }>({ force: null, dir: 0, whole: true });
  const host = useRef<HTMLDivElement>(null), tip = useRef<HTMLDivElement>(null), codeHost = useRef<HTMLDivElement>(null), logBox = useRef<HTMLDivElement>(null);
  const view = useRef<Viewport | null>(null), editor = useRef<EditorView | null>(null), runner = useRef<Worker | null>(null), control = useRef<Int32Array | null>(null), deadline = useRef(0), history = useRef<History>({ t: [], v: [] }), clip = useRef<Chunk | null>(null);

  // ── 由文件算出來的東西；改程式文字不會重算
  const design = useMemo(() => doc, [doc.parts, doc.links, doc.wires, doc.pose, doc.env, doc.meshes, doc.allow, doc.gauges]); // eslint-disable-line
  const R = useMemo(() => resolveAll(design), [design.parts, design.meshes]), P = useMemo(() => placeAll(design, R), [R, design.pose]);
  const compiled = useMemo(() => compile(design, R), [R, design.links, design.pose]), analysis = useMemo(() => analyze(design, R), [R, design.wires]);
  const selected = useMemo(() => sel.filter((x) => R.has(x)), [sel, R]);
  const programRef = useRef(doc.program); programRef.current = doc.program;
  const selectMany = (ids: string[], add: boolean) => setSel((s) => (!add ? ids : ids.every((x) => s.includes(x)) ? s.filter((x) => !ids.includes(x)) : [...s, ...ids.filter((x) => !s.includes(x))]));
  const varErrors = useMemo(() => applyVars(doc).errors, [doc]);
  // 每次畫面更新都送：3D 重建（例如熱更新）後也會套回隱藏與隔離
  useEffect(() => { view.current?.setHidden(hidden, isolated); view.current?.setTheme(dark); });
  // ── 主題：淺色、深色或跟著系統；記在這台瀏覽器
  const [theme, setTheme] = useState<Theme>(() => { try { const t = localStorage.getItem('rb-theme'); return t === 'light' || t === 'dark' ? t : 'auto'; } catch { return 'auto'; } });
  const [sysDark, setSysDark] = useState(() => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => { if (typeof matchMedia !== 'function') return; const m = matchMedia('(prefers-color-scheme: dark)'), f = () => setSysDark(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  const dark = theme === 'dark' || (theme === 'auto' && sysDark);
  useEffect(() => { document.documentElement.dataset.theme = dark ? 'dark' : 'light'; try { localStorage.setItem('rb-theme', theme); } catch { /* 存不了就只在這次有效 */ } }, [dark, theme]);
  const routes = useMemo(() => plainRoutes(design.wires, R, compiled).map((r, i) => { const o = r && checked.routes.get(design.wires[i].join()); return r && o && (['a', 'b'] as const).every((k) => o[k].body === r[k].body && o[k].p.every((v, n) => Math.abs(v - r[k].p[n]) < 1e-9)) ? o : r; }), [design.wires, R, compiled, checked.routes]);
  const findings = useMemo<Finding[]>(() => {
    const name = (x: string) => R.get(x)?.part.name;
    const hits = checked.clashes.filter((c) => R.has(c.a) && R.has(c.b) && !design.allow.some((a) => a.includes(c.a) && a.includes(c.b))).map((c): Finding => ({ level: 'bad', text: `${name(c.a)}和${name(c.b)}重疊 ${(c.depth * 1000).toFixed(1)} mm`, parts: [c.a, c.b], fix: 'allow' }));
    return [...(checked.error ? [{ level: 'bad' as const, text: `物理引擎無法載入這個設計：${checked.error}`, parts: [] }] : []), ...hits, ...designChecks(design, R, P, analysis)];
  }, [design, R, P, analysis, checked]);
  const clash = useMemo(() => new Set(checked.clashes.filter((c) => !design.allow.some((a) => a.includes(c.a) && a.includes(c.b))).flatMap((c) => [c.a, c.b])), [checked.clashes, design.allow]);
  const flags = useMemo(() => { const m = new Map<string, boolean>(); for (const i of analysis.issues) for (const p of i.pins) m.set(p, i.danger || m.get(p) === true); for (const p of hint) if (!m.has(p)) m.set(p, false); return m; }, [analysis, hint]);
  const wire = useMemo(() => ({ from, picked, flags }), [from, picked, flags]);
  const weight = useMemo(() => massOf(design, R, P, robotParts(design, R)).mass, [design, R, P]);
  // 底座鎖在世界上（手臂、工作站）的推整台沒有意義：只能推某個零件。和模擬器選主剛體的規則相同：有控制板就看它那一串的最上層
  const free = useMemo(() => {
    const root = (id: string) => { let p = partById(design, id); while (p?.parent) p = partById(design, p.parent.part); return p; };
    const brain = design.parts.find((p) => R.get(p.id)?.type.device === 'esp32');
    if (brain) return !root(brain.id)?.fixed;
    return robotParts(design, R).some((id) => { const p = partById(design, id); return !p?.parent && !p?.fixed; });
  }, [design, R]);
  const pushPart = mode === 'test' && selected.length === 1 ? selected[0] : null, wholePush = free && (push.whole || !pushPart);
  const force = push.force ?? Math.max(1, +(weight * 9.8 * 0.5).toPrecision(1)), problems = findings.filter((f) => f.level !== 'info').length;

  // ── 動作
  const print = useCallback((text: string, bad = false) => setLog((l) => [...l.slice(-199), { text, bad }]), []);
  // Arduino C++：語言切換、編輯器語法、執行前編譯（src/arduino/useCpp.ts）
  const cpp = useCpp(editor, doc, code, print), langRef = useRef(cpp.lang); langRef.current = cpp.lang;
  const stop = useCallback(() => { runner.current?.terminate(); runner.current = null; setStatus('idle'); }, []);
  const select = (x: string | null, add = false) => setSel((s) => (x === null ? (add ? s : []) : add ? (s.includes(x) ? s.filter((y) => y !== x) : [...s, x]) : [x]));
  // ── 料件工坊
  const [forgeParts, setForgeParts] = useState<PartSpecJson[]>([]), [forgeOpen, setForgeOpen] = useState(false), forgeRef = useRef<PartSpecJson[]>([]);
  const forgeChange = (f: (l: PartSpecJson[]) => PartSpecJson[]) => {
    const old = forgeRef.current, next = f(old), was = new Map(old.map((j) => [j.id, JSON.stringify(j)]));
    for (const j of next) if (was.get(j.id) !== JSON.stringify(j)) void saveForgePart(j).catch(() => setToast(`「${j.name}」存不進瀏覽器`));
    for (const j of old) if (!next.some((x) => x.id === j.id)) void deleteForgePart(j.id).catch(() => {});
    installParts(next, TYPES, BUILT_IN);
    forgeRef.current = next; setForgeParts(next);
  };
  const forgePlace = (j: PartSpecJson) => {
    const r = installParts([j], TYPES, BUILT_IN)[0];
    if (r.error) { setToast(`「${j.name}」不能放進來：${r.error}`); return; }
    change((d) => ({ ...d, partTypes: [...(d.partTypes ?? []).filter((x) => x.id !== j.id), j], meshes: { ...d.meshes, ...partMeshes(j) } }), 'forge');
    setForgeOpen(false); start({ kind: 'new', type: j.id });
  };
  const start = (item: Item) => { if (mode !== 'design') go('design'); setPlacing(item); view.current!.start(item); };
  const cancel = () => { view.current!.stop(); setPlacing(null); };
  const go = (m: Mode) => { if (placing) cancel(); if (m !== 'test') stop(); if (m === 'test') setToast((t) => (t?.includes(PROGRAM_HINT_MARK) ? null : t)); // 已經在程式分頁，提示不用再留著
    setMode(m); setFrom(null); setPicked(null); setHint([]); setSide('main'); };
  const remove = () => { if (!selected.length) return; const n = withSubtrees(doc, selected).length; change((d) => removeParts(d, selected)); setSel([]); setToast(`刪掉了 ${n} 個零件${n > selected.length ? '（包含裝在上面的）' : ''}，可以復原`); };
  const twice = (f: typeof mirror | typeof duplicate) => { if (!selected.length) return; const r = f(doc, selected); change(() => r.doc); setSel(r.ids); };
  const keep = () => { const c = extract(doc, selected), n = chunks.filter((x) => x.name === c.name || x.name.startsWith(`${c.name} `)).length, name = n ? `${c.name} ${n + 1}` : c.name, s = { id: freshId(), name, chunk: { ...c, name } }; saveChunk(s).then(() => { setChunks((x) => [...x, s]); setToast(`「${name}」已收進零件庫的「我的」`); }, () => setToast('存不進瀏覽器，空間可能不足')); };
  const connect = (t: string | null) => {
    setPicked(null); setHint([]);
    if (!t || t === from) { setFrom(null); return; }
    if (!from) { setFrom(t); return; }
    const w: Wire = [from, t];
    if (!doc.wires.some((x) => sameWire(x, w))) change((d) => ({ ...d, wires: [...d.wires, w] }));
    setFrom(null);
  };
  const peak = useMemo(() => Object.fromEntries(stats.filter((s) => R.has(s.id)).map((s) => [s.id, s.peakCurrent])), [stats, R]);
  const unplug = () => { if (picked) change((d) => ({ ...d, wires: d.wires.filter((w) => !sameWire(w, picked)) })); setPicked(null); };
  const fix = (f: Finding) => {
    if (f.fix === 'allow') change((d) => ({ ...d, allow: [...d.allow, [f.parts[0], f.parts[1]]] }));
    else if (f.fix === 'ground') change((d) => { const root = rootOf(d, f.parts[0]), r = resolveAll(d), b = boundsOf(d, r, placeAll(d, r), subtree(d, root.id)); return patch(d, root.id, (p) => ({ ...p, pos: [p.pos[0], p.pos[1], p.pos[2] - b.min[2]] })); });
  };
  const setCode = (text: string) => { const v = editor.current!; v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } }); };
  const saveRef = useRef<() => Promise<void>>(async () => {});
  saveRef.current = async () => { await saveDoc(id, doc); setCurrent(id); };
  const open = async (d: Doc, key = freshId(), note?: string) => {
    stop(); cancel();
    try { await saveRef.current(); } catch { if (!confirm('目前這台存不進瀏覽器，開啟別台會失去修改。要繼續嗎？')) return; }
    openDoc(d); setId(key); setToast([note, d.program.trim() ? PROGRAM_HINT(d.program.trim().split('\n').length) : ''].filter(Boolean).join(' ') || null); setSel([]); setFrom(null); setPicked(null); setLog([]); setChannels([]); setFrame(null); setStats([]); setHeat([]); setHidden(new Set()); setIsolated(null); setChecked({ clashes: [], routes: new Map(), error: null }); history.current = { t: [], v: [] }; setCode(d.program); setMode('design'); setLeft(d.parts.length ? 'tree' : 'library'); setPush({ force: null, dir: 0, whole: true });
  };

  // ── 3D 畫面只建一次，事件透過 ref 拿最新的函式
  const events = useRef<ViewEvents>(null!);
  events.current = {
    select, cancel: () => setPlacing(null), pin: connect, pickWire: (w) => { setPicked(w); setFrom(null); },
    place: (item, parent, world) => {
      setPlacing(null);
      if (item.kind === 'move') { change((d) => attach(d, item.id, parent, world)); return; }
      if (item.kind === 'chunk') { const r = insert(doc, item.chunk, parent, world); change(() => r.doc); setSel(r.ids.slice(0, 1)); return; }
      const r = addPart(doc, item.type, null, world); change(() => (parent ? attach(r.doc, r.id, parent, world) : r.doc)); setSel([r.id]);
    },
    moved: (x, world) => change((d) => moveTo(d, x, world)),
    group: (ids, delta) => change((d) => { const R2 = resolveAll(d), P2 = placeAll(d, R2); return ids.reduce((acc, x) => moveTo(acc, x, mul(delta, P2.get(x)!.body)), d); }),
    drop: (ids, delta, target, at) => { change((d) => { const R2 = resolveAll(d), P2 = placeAll(d, R2); return mountOn(ids.reduce((acc, x) => moveTo(acc, x, mul(delta, P2.get(x)!.body)), d), ids, target, at); }); setToast(`吸在「${partById(doc, target)?.name ?? target}」上，並裝在它上面；可以復原`); },
    mateFirst: (a) => { setMating((m) => ({ ...m, first: !!a })); if (a) setSel([a.id]); },
    mate: (a, b) => { setMating((m) => ({ ...m, first: false })); const r = mateFaces(doc, a, b, mating.how, mating.gap / 1000, mating.mount); if ('error' in r) { setToast(r.error); return; } change(() => r.doc); setSel([a.id]); setToast(`「${partById(doc, a.id)!.name}」${mating.how === 'flush' ? '貼到' : '對齊'}「${partById(doc, b.id)!.name}」${mating.mount ? '，並裝在它上面' : ''}；可以復原`); },
    selectMany: (ids, add) => setSel((s) => (add ? [...new Set([...s, ...ids])] : ids)), pose: (x, q, n) => change((d) => ({ ...d, pose: { ...d.pose, [x]: q } }), `drag${n}`),
    hover: (h, x, y) => {
      const t = tip.current!, text = !h ? '' : h.note ?? (h.pin ? fullLabel(R, h.pin) : h.wire ? `${fullLabel(R, h.wire[0])} 接 ${fullLabel(R, h.wire[1])}` : R.get(h.part!)?.part.name ?? '');
      t.hidden = !text; t.textContent = text; t.style.transform = `translate(${Math.min(x + 16, host.current!.clientWidth - t.offsetWidth - 4)}px, ${Math.max(0, y - 30)}px)`;
    },
  };
  useEffect(() => {
    const e = () => events.current;
    const v = new Viewport(host.current!, { select: (...a) => e().select(...a), place: (...a) => e().place(...a), cancel: () => e().cancel(), moved: (...a) => e().moved(...a), mate: (...a) => e().mate(...a), mateFirst: (...a) => e().mateFirst(...a), group: (...a) => e().group(...a), drop: (...a) => e().drop(...a), selectMany: (...a) => e().selectMany(...a), pose: (...a) => e().pose(...a), pin: (...a) => e().pin(...a), pickWire: (...a) => e().pickWire(...a), hover: (...a) => e().hover(...a) });
    view.current = v;
    // 用目前這台的程式建立；熱更新或重新掛載時 effect 會重跑，不能用第一次載入的那台
    const c = new EditorView({ doc: programRef.current, parent: codeHost.current!, extensions: [basicSetup, cpp.extensions(langRef.current), oneDark, EditorView.updateListener.of((u) => { if (u.docChanged) program(u.state.doc.toString()); })] });
    editor.current = c;
    listChunks().then(setChunks, () => {});
    // 料件工坊存在這台電腦的自訂零件：登錄成型號，零件庫「我的」看得到
    loadForgeParts().then(({ parts, broken }) => { installParts(parts, TYPES, BUILT_IN); forgeRef.current = parts; setForgeParts(parts); if (broken.length) setToast(`有 ${broken.length} 個自訂零件格式不對，沒有載入：${broken.slice(0, 3).join('、')}`); }, () => {});
    return () => { v.dispose(); c.destroy(); runner.current?.terminate(); };
  }, [first, program, cpp.extensions]);
  useEffect(() => { view.current!.set({ doc: design, R, P, compiled, routes, mode, tool, selected, clash, showWires: showWires || mode === 'wire', wire, snap, magnet }); view.current!.fitOnce(id); }, [design, R, P, compiled, routes, mode, tool, selected, clash, showWires, wire, snap, magnet, id]);
  useEffect(() => { stop(); view.current!.resetLive(); }, [design, stop]);
  useEffect(() => { const b = logBox.current!; b.scrollTop = b.scrollHeight; }, [log]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 6000); return () => clearTimeout(t); }, [toast]);

  // ── 自動存檔
  useEffect(() => { const t = setTimeout(() => saveRef.current().catch(() => setToast('存不進瀏覽器。請用「檔案」裡的「匯出檔案」保存')), 600); return () => clearTimeout(t); }, [doc, id]);
  useEffect(() => { const f = () => { if (document.hidden) void saveRef.current().catch(() => {}); }; document.addEventListener('visibilitychange', f); return () => document.removeEventListener('visibilitychange', f); }, []);

  // ── 重疊檢查與走線放在背景算
  useEffect(() => {
    setChecking(true);
    let w: Worker | null = null;
    const t = setTimeout(() => {
      w = newWorker();
      w.onmessage = (e: MessageEvent<FromWorker>) => {
        const m = e.data;
        if (m.type === 'checked') setChecked({ clashes: m.clashes, error: m.error, routes: new Map(m.routes.flatMap((r, i) => (r ? [[design.wires[i].join(), r] as const] : []))) });
        else if (m.type === 'crash') setChecked((c) => ({ ...c, error: m.message }));
        setChecking(false); w?.terminate();
      };
      w.postMessage({ type: 'check', doc: design, n: 0 } satisfies ToWorker);
    }, 350);
    return () => { clearTimeout(t); w?.terminate(); };
  }, [design]);

  // ── 執行
  const run = async () => {
    stop(); setLog([]); setFrame(null); setStats([]); setHeat([]); history.current = { t: [], v: [] }; view.current!.resetLive();
    if (!crossOriginIsolated) { print('瀏覽器未啟用跨來源隔離，無法即時執行。請確認伺服器標頭設定。', true); return; }
    if (!analysis.ready) print('控制板沒有通電，只模擬物理動作。');
    // C++ 先編譯；編譯不過或取消就不跑（原因已印在輸出區）
    const wasm = cpp.lang === 'cpp' && analysis.ready ? await cpp.prepare() : null;
    if (cpp.lang === 'cpp' && analysis.ready && !wasm) return;
    if (runner.current) return; // 編譯時已經有別的執行開始了
    const shared = new SharedArrayBuffer(16), w = newWorker();
    control.current = new Int32Array(shared); runner.current = w;
    setStatus('loading'); deadline.current = performance.now() + 30000;
    let names: string[] = [], main: string | null = null, n = 0;
    w.onmessage = (e: MessageEvent<FromWorker>) => {
      if (runner.current !== w) return;
      const m = e.data;
      if (m.type === 'ready') { names = m.names; main = m.main; setChannels(m.channels); setStatus('running'); }
      else if (m.type === 'frame') {
        deadline.current = performance.now() + 8000;
        view.current!.setLive(names, m.bodies, main);
        const h = history.current; h.t.push(m.t); h.v.push(m.values); if (h.t.length > 600) { h.t.shift(); h.v.shift(); }
        if (n++ % 6 === 0) setFrame({ t: m.t, values: m.values, failed: m.failed });
      } else if (m.type === 'print') print(m.text);
      else if (m.type === 'warn') print(m.text, true);
      else if (m.type === 'done') { if (analysis.ready) print('程式已結束，物理再跑 20 秒'); }
      else if (m.type === 'end') { if (m.error) print(m.error, true); setStats(m.stats); setHeat(m.heat); stop(); }
      else if (m.type === 'crash') { print(m.message, true); stop(); }
    };
    w.onerror = (e) => { print(e.message || '模擬器載入失敗', true); stop(); };
    w.postMessage({ type: 'live', doc, control: shared, ...(wasm ? { wasm } : {}) } satisfies ToWorker, wasm ? [wasm.buffer] : []);
  };
  useEffect(() => {
    if (status === 'idle') return;
    const t = setInterval(() => { if (performance.now() < deadline.current) return; print(`程式太久沒有讓時間前進，已停止。請在迴圈裡加上 ${langRef.current === 'cpp' ? 'delay()' : 'time.sleep_ms()'}。`, true); stop(); }, 500);
    return () => clearInterval(t);
  }, [status, print, stop]);
  const shove = () => {
    const c = control.current; if (!c) return;
    const part = wholePush ? null : pushPart, body = part ? compiled.where.get(part)?.body : null, k = body ? compiled.bodies.findIndex((b) => b.name === body) + 1 : 0;
    if (!wholePush && !k) return;
    Atomics.store(c, 1, Math.round(force * 100)); Atomics.store(c, 2, push.dir); Atomics.store(c, 3, k); Atomics.add(c, 0, 1);
    view.current!.showPush(push.dir, part, force / Math.max(0.1, weight * 9.8));
  };

  // ── 快速鍵
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (typing(e) || view.current!.active) return;
    const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey, des = mode === 'design';
    if (mod && k === 'z') (e.shiftKey ? redo : undo)(); else if (mod && k === 'y') redo();
    else if (des && mod && k === 'c' && selected.length) { clip.current = extract(doc, selected); setToast('已複製，按 Ctrl+V 再點位置貼上'); }
    else if (des && mod && k === 'v' && clip.current) start({ kind: 'chunk', chunk: clip.current });
    else if (des && mod && k === 'd' && selected.length) twice(duplicate);
    else if (mod) return;
    else if (k === 'delete' || k === 'backspace') { if (mode === 'wire') unplug(); else if (des) remove(); }
    else if (k === 'escape') { setSel([]); setFrom(null); setPicked(null); } else if (des && k === 'g') setTool('move'); else if (des && k === 'r') setTool('rotate'); else if (des && k === 'j') setTool('joint'); else if (des && k === 'm') setTool('mate');
    else return;
    e.preventDefault();
  };
  useEffect(() => { const f = (e: KeyboardEvent) => keys.current(e); addEventListener('keydown', f); return () => removeEventListener('keydown', f); }, []);

  const addPins = () => { const text = pinout(analysis.circuit, R); if (!text) { setToast('控制板還沒有接任何東西'); return; } setCode(`${text}\n${doc.program}`); go('test'); setToast('腳位設定已加在程式最前面'); };
  const blocked = !doc.parts.length ? '還沒有零件' : !analysis.safe ? analysis.issues.find((i) => i.danger)!.text : null;
  const one = selected.length === 1 ? selected[0] : null, flat = mode === 'wire' && plan2d;
  return (
    <div className="app" data-mode={mode}>
      <header>
        <h1>RobotBench</h1>
        <FileMenu doc={doc} id={id} open={(d, k, n) => void open(d, k, n)} copy={() => void open({ ...doc, name: `${doc.name} 2` })} flush={() => saveRef.current()} say={setToast} />
        <button className="with-ico" onClick={() => setForgeOpen(true)} title="匯入或自己建立零件，也可以用文字請 Claude 生成"><Icon name="catMine" decorative />料件工坊</button>
        <input className="docname" aria-label="機器人名稱" value={doc.name} onChange={(e) => change((d) => ({ ...d, name: e.target.value }), 'name')} />
        <button className="with-ico" disabled={!canUndo} onClick={undo} title="復原（Ctrl+Z）"><Icon name="undo" decorative />復原</button><button className="with-ico" disabled={!canRedo} onClick={redo} title="重做（Ctrl+Y）"><Icon name="redo" decorative />重做</button>
        <div className="modes" role="group" aria-label="模式">{(Object.keys(MODES) as Mode[]).map((m) => <button key={m} className="with-ico" aria-pressed={mode === m} onClick={() => go(m)}><Icon name={MODE_ICON[m]} decorative />{MODES[m]}</button>)}</div>
        <div className="actions">{mode === 'test' && <button className="primary" disabled={(!!blocked && status === 'idle') || cpp.busy} onClick={status === 'idle' ? () => void run() : stop}>{status === 'idle' ? '執行' : '停止'}</button>}
          <button className="ico-btn" onClick={() => setTheme(THEME_NEXT[theme])} title={`主題：${THEME_WORD[theme]}（按一下換成${THEME_WORD[THEME_NEXT[theme]]}）`} aria-label={`主題：${THEME_WORD[theme]}`}><Icon name={THEME_ICON[theme]} decorative /></button></div>
      </header>

      <section className="leftbar" aria-label="零件" hidden={mode !== 'design'}>
        <nav role="tablist"><button role="tab" aria-selected={left === 'library'} onClick={() => setLeft('library')}>零件庫</button><button role="tab" aria-selected={left === 'tree'} onClick={() => setLeft('tree')}>結構（{doc.parts.length}）</button></nav>
        <div className="panel">{left === 'library' ? <Library placing={placing} start={start} forge={forgeParts} openForge={() => setForgeOpen(true)} chunks={chunks} removeChunk={(x) => void deleteChunk(x).then(() => setChunks((c) => c.filter((y) => y.id !== x)))} /> : <Tree doc={doc} R={R} selected={selected} select={selectMany} hidden={hidden} setHidden={setHidden} isolated={isolated} isolate={setIsolated} change={change} />}</div>
      </section>
      <section className="code" aria-label="程式" hidden={mode !== 'test'}>
        {mode === 'test' && <Suspense fallback={null}><CodeBar lang={cpp.lang} set={(l) => void cpp.setLang(l)} state={cpp.state} cancel={cpp.cancel} busy={cpp.busy || status !== 'idle'} /></Suspense>}
        <div className="editor" ref={codeHost} />
        <div className="log" role="log" ref={logBox}>{log.length === 0 && <div className="dim">程式輸出會顯示在這裡</div>}{log.map((l, i) => <div key={i} className={l.bad ? 'bad' : undefined}>{l.text}</div>)}</div>
      </section>

      <section className="stage" aria-label="3D 工作區">
        <div className="view" ref={host} style={{ visibility: flat ? 'hidden' : undefined }} />
        <div className="tip" ref={tip} hidden />
        {flat && <Diagram doc={design} R={R} analysis={analysis} view={wire} onPin={connect} onWire={(w) => { setPicked(w); setFrom(null); }} />}
        <div className="toolbar">
          {mode === 'design' && !placing && <>
            <div className="modes">{([['move', '移動', 'G'], ['rotate', '旋轉', 'R'], ['mate', '貼合', 'M'], ['joint', '轉關節', 'J']] as const).map(([k, l, s]) => <button key={k} className="with-ico" aria-pressed={tool === k} title={`${l}（快速鍵 ${s}）`} onClick={() => { setTool(k); view.current?.clearMate(); setMating((m) => ({ ...m, first: false })); }}><Icon name={TOOL_ICON[k]} decorative />{l}</button>)}</div>
            {tool === 'mate' && <><strong>{mating.first ? '再點目標零件的面' : '先點要移動的零件的面'}</strong><select aria-label="貼合方式" value={mating.how} onChange={(e) => setMating({ ...mating, how: e.target.value as 'flush' | 'align' })}><option value="flush">面對面貼上</option><option value="align">朝同方向對齊</option></select><label>間距<input type="number" aria-label="間距（mm）" step={0.5} value={mating.gap} onChange={(e) => setMating({ ...mating, gap: +e.target.value || 0 })} style={{ width: '4em' }} />mm</label><label className="check"><input type="checkbox" checked={mating.mount} onChange={(e) => setMating({ ...mating, mount: e.target.checked })} />裝在目標上</label></>}
            {tool === 'move' && <><button className="with-ico" aria-pressed={magnet.on} title="靠近別的零件就吸住（拖曳時按 Ctrl 暫停）" onClick={() => setMagnet({ ...magnet, on: !magnet.on })}><Icon name={magnet.on ? 'magnet' : 'magnetOff'} decorative />吸附</button>{magnet.on && <label className="check" title="吸上去以後裝在那顆零件上，之後跟著它動"><input type="checkbox" checked={magnet.mount} onChange={(e) => setMagnet({ ...magnet, mount: e.target.checked })} />吸上就裝上</label>}</>}
            {tool !== 'mate' && <><label>對齊<select value={snap.mm} onChange={(e) => setSnap({ ...snap, mm: +e.target.value })}>{[0, 1, 2.5, 5, 10, 50].map((v) => <option key={v} value={v}>{v ? `${v} mm` : '不對齊'}</option>)}</select></label>
            <label><select aria-label="角度對齊" value={snap.deg} onChange={(e) => setSnap({ ...snap, deg: +e.target.value })}>{[0, 1, 5, 15, 45, 90].map((v) => <option key={v} value={v}>{v ? `${v}°` : '任意角度'}</option>)}</select></label></>}
          </>}
          {placing && <><strong>點一下放好</strong><button onClick={() => view.current!.spin()}>轉 90°（R）</button><button onClick={() => view.current!.flip()}>換接觸面（F）</button><button onClick={cancel}>取消（Esc）</button></>}
          {mode === 'wire' && <div className="modes"><button aria-pressed={!plan2d} onClick={() => setPlan2d(false)}>實體 3D</button><button aria-pressed={plan2d} onClick={() => setPlan2d(true)}>接線圖</button></div>}
          {!flat && !placing && <div className="looks">{([['fit', '全部'], ['front', '前'], ['side', '側'], ['top', '上']] as const).map(([k, l]) => <button key={k} onClick={() => view.current!.look(k)}>{l}</button>)}{mode !== 'wire' && doc.wires.length > 0 && <label className="check"><input type="checkbox" checked={showWires} onChange={(e) => setShowWires(e.target.checked)} />線</label>}</div>}
        </div>
        {forgeOpen && <PartForge mine={forgeParts} change={forgeChange} place={forgePlace} close={() => setForgeOpen(false)} />}
        {toast && <div className="toast" role="status">{toast}<button className="link" onClick={() => setToast(null)}>關閉</button></div>}
        {mode === 'design' && doc.parts.length > 0 && selected.length > 0 && <button className="checkchip" data-bad={problems > 0 || undefined} onClick={() => { setSel([]); setSide('main'); }}>{problems ? `設計檢查：${problems} 項要看` : '設計檢查沒有問題'}</button>}
        {mode === 'test' && <>
          <div className="state" data-bad={frame?.failed || undefined}>{status === 'loading' ? '載入引擎中' : frame?.failed ? '傾斜超過上限' : status === 'running' ? '模擬中' : '待機'}</div>
          {blocked && <div className="notice"><strong>還不能執行：</strong>{blocked} <button onClick={() => go(doc.parts.length ? 'wire' : 'design')}>{doc.parts.length ? '去接線' : '去設計'}</button></div>}
          <div className="pushbar">
            <span className="push-who">{free ? <label><select aria-label="推誰" value={push.whole ? 'whole' : 'part'} onChange={(e) => setPush({ ...push, whole: e.target.value === 'whole' })}><option value="whole">推整台</option><option value="part">推選取的零件</option></select></label> : <span>底座鎖在世界上，只能推某個零件</span>}
              {!wholePush && <small>{pushPart ? `推「${partById(design, pushPart)?.name ?? pushPart}」` : '先在 3D 上點要推的零件（例如夾爪、末端、木塊）'}</small>}</span>
            <Num label="推力" unit="N" min={0} max={1e6} value={force} onChange={(v) => setPush({ ...push, force: v })} />
            <label>方向<select value={push.dir} onChange={(e) => setPush({ ...push, dir: +e.target.value })}><option value={0}>往前</option><option value={180}>往後</option><option value={90}>往左</option><option value={-90}>往右</option><option value={1000}>往上</option><option value={-1000}>往下</option></select></label>
            <button disabled={status !== 'running' || (!wholePush && !pushPart)} onClick={shove}>推一下</button>
          </div>
        </>}
      </section>

      <section className="side" aria-label="內容">
        <nav role="tablist"><button role="tab" aria-selected={side === 'main'} onClick={() => setSide('main')}>{mode === 'design' ? (selected.length ? '選取的零件' : '整台機器人') : mode === 'wire' ? '接線檢查' : '即時數據'}</button>{mode === 'test' && <button role="tab" aria-selected={side === 'batch'} onClick={() => setSide('batch')}>公差模擬</button>}{mode === 'design' && <button role="tab" aria-selected={side === 'vars'} onClick={() => setSide('vars')}>變數{varErrors.length ? `（${varErrors.length}）` : ''}</button>}<button role="tab" aria-selected={side === 'bom'} onClick={() => setSide('bom')}>零件與成本</button></nav>
        <div className="panel" hidden={side !== 'main'}>
          {mode === 'design' && (one ? <Inspector key={one} doc={design} R={R} P={P} id={one} change={change} act={{ move: () => start({ kind: 'move', id: one }), copy: () => twice(duplicate), mirror: () => twice(mirror), remove, keep, focus: () => view.current!.look('part', one), wires: () => { go('wire'); view.current!.look('part', one); } }} />
            : selected.length ? <div><p><strong>選了 {selected.length} 個零件</strong>，共 {kg(massOf(design, R, P, withSubtrees(design, selected)).mass)}</p><ul className="notes">{selected.map((x) => <li key={x}>{partById(design, x)!.name}（{TYPES[partById(design, x)!.type].name}）</li>)}</ul><div className="chips"><button onClick={() => twice(duplicate)}>複製</button><button onClick={() => twice(mirror)}>左右鏡射</button><button onClick={keep}>存成我的零件</button><button className="warn" onClick={remove}>刪除</button></div><h2>連接</h2><Links doc={design} R={R} change={change} select={setSel} /></div>
              : <Overview doc={design} R={R} P={P} change={change} findings={findings} checking={checking} select={setSel} fix={fix} say={setToast} focus={(p) => view.current?.lookAt(p)} />)}
          {mode === 'wire' && <WireSide doc={design} R={R} P={P} analysis={analysis} change={change} view={wire} say={setToast} show={setHint} unplug={unplug} pinout={addPins} routes={routes} peak={peak} />}
          {mode === 'test' && <Live channels={channels} values={frame?.values ?? []} time={frame?.t ?? null} history={history} stats={stats} heat={heat} ambient={doc.env.ambient} R={R} />}
        </div>
        {mode === 'test' && <div className="panel" hidden={side !== 'batch'}><Batch key={id} doc={doc} change={change} ready={analysis.ready && !blocked} /></div>}
        {side === 'vars' && mode === 'design' && <div className="panel"><Vars doc={doc} change={change} errors={varErrors} sel={selected} select={(ids: string[]) => setSel(ids)} /></div>}
        {side === 'bom' && <div className="panel"><Bom doc={design} R={R} /></div>}
      </section>
    </div>
  );
}
