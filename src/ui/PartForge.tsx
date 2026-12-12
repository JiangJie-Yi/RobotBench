/**
 * 料件工坊：手動建立、匯入（零件檔、STL、規格表、規格書文字）、用文字請 AI 摘錄，三條路都進同一個編輯區。
 * 編輯區即時檢查（validatePart）並用 3D 預覽外形、接點、腳位與關節；通過檢查才能存到「我的零件」或匯出。
 *
 * 跟主程式的接法見 notes/handoff/forge.md：
 * - 「我的零件」由呼叫端保管，用 change(f) 更新（寫法同 Inspector 的 Change）。
 * - 本檔附了一組瀏覽器儲存（IndexedDB「robotbench-forge」）的小函式，呼叫端可以直接用。
 */
import { useEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { partProps, resolve, TYPES, type PartInst, type Resolved } from '../core/doc.ts';
import { ASSUME, type Grade } from '../core/param.ts';
import type { Meshes } from '../core/shapes.ts';
import type { DeviceKind, Group } from '../core/types.ts';
import { MATERIALS } from '../core/materials.ts';
import { compilePart, exportPart, GROUPS, partMeshes, validatePart, type Issue, type ParamJson, type PartSpecJson } from '../core/partSchema.ts';
import {
  blanksOf, bodyFrom, candidatesToValues, DEVICE_WORDS, extractSpecs, fromDraft, newPartId, parsePartFile, parseTable, partFileName, partFileText,
  partFromStl, tableCandidates, TEMPLATE_DEVICES, todayIso, type Candidate,
} from '../core/partImport.ts';
import {
  AI_MODEL, AI_SOURCE, disclosure, estimateCost, forgetKey, generatePart, inputProblems, keyProblem, loadKey, maskKey, saveKey, SYSTEM_PROMPT,
  unverified, upgradeParam, upgradeProblem, userMessage, type AIInput,
} from '../core/partAI.ts';
import { GradeBadge, Icon, iconFor, ToneIcon, type IconName } from './icons.tsx';
import { kg, mmOf, num } from './format.ts';
import { disposeView, partView } from './meshes.ts';
import './forge.css';

// ─────────────────────────────── 對外介面

/** 更新「我的零件」清單；寫法同 Inspector 的 Change */
export type ForgeChange = (f: (mine: PartSpecJson[]) => PartSpecJson[], tag?: string) => void;
export interface ForgeProps {
  /** 我的零件（呼叫端保管） */
  mine: readonly PartSpecJson[];
  change: ForgeChange;
  /** 放進目前的機器人；沒給就不顯示這個按鈕。呼叫端負責登錄型號與 meshes */
  place?: (j: PartSpecJson) => void;
  close: () => void;
}

// ─────────────────────────────── 瀏覽器儲存（我的零件）

const DB = 'robotbench-forge', STORE = 'parts';
function forgeDb(): Promise<IDBDatabase> {
  return new Promise((ok, no) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE, { keyPath: 'id' }); };
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
}
async function forgeRun<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await forgeDb();
  try { return await new Promise<T>((ok, no) => { const q = f(db.transaction(STORE, mode).objectStore(STORE)); q.onsuccess = () => ok(q.result as T); q.onerror = () => no(q.error); }); } finally { db.close(); }
}
/** 讀出存在這台電腦的自訂零件；壞掉的略過並回報 */
export async function loadForgeParts(): Promise<{ parts: PartSpecJson[]; broken: string[] }> {
  const all = await forgeRun<unknown[]>('readonly', (s) => s.getAll()), parts: PartSpecJson[] = [], broken: string[] = [];
  for (const raw of all) { const c = validatePart(raw); if (c.ok && c.part) parts.push(c.part); else broken.push(String((raw as { name?: unknown })?.name ?? (raw as { id?: unknown })?.id ?? '?')); }
  return { parts: parts.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant')), broken };
}
export const saveForgePart = (j: PartSpecJson) => forgeRun<IDBValidKey>('readwrite', (s) => s.put(j));
export const deleteForgePart = (id: string) => forgeRun<undefined>('readwrite', (s) => s.delete(id));

// ─────────────────────────────── 小工具

const PREVIEW_KEY = '__forge_preview';
interface Preview { r: Resolved; meshes: Meshes; mass: number; size: number }
/** 暫時登錄成型號、解出外形；用完馬上拿掉，不影響零件庫 */
function previewOf(j: PartSpecJson): Preview | string {
  try {
    TYPES[PREVIEW_KEY] = compilePart(j);
    const meshes = partMeshes(j);
    const inst: PartInst = { id: 'forge-preview', type: PREVIEW_KEY, name: j.name, parent: null, pos: [0, 0, 0], rot: [1, 0, 0, 0] };
    const r = resolve(inst, meshes);
    const [a, b] = partProps(r, meshes);
    const box = new THREE.Box3();
    for (const s of r.shapes) box.expandByPoint(new THREE.Vector3(...s.pos));
    const size = Math.max(0.02, box.getSize(new THREE.Vector3()).length(), ...r.shapes.map((s) => (s.kind === 'box' ? Math.max(...s.size) : s.kind === 'cyl' || s.kind === 'capsule' ? Math.max(2 * s.r, s.h) : s.kind === 'sphere' ? 2 * s.r : 0.05)));
    return { r, meshes, mass: a.mass + b.mass, size };
  } catch (e) { return `無法預覽：${(e as Error).message}`; } finally { delete TYPES[PREVIEW_KEY]; }
}
function download(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const GRADES: Grade[] = ['A', 'B', 'C', 'D'];
const devName = (d: DeviceKind | null | undefined) => DEVICE_WORDS[d ?? ''] ?? d ?? '結構件';
const iconOfPart = (j: PartSpecJson): IconName => iconFor(j.device ?? (j.shapes.some((s) => s.kind === 'mesh') ? 'stl' : 'plate'));

function Msgs({ tone, list }: { tone: 'bad' | 'warn' | 'info' | 'good'; list: readonly string[] }) {
  if (!list.length) return null;
  return <ul className={`pf-msgs pf-${tone}`}>{list.map((m, i) => <li key={i}><ToneIcon tone={tone} size={15} decorative />{m}</li>)}</ul>;
}
function Btn({ icon, children, primary, ...rest }: { icon?: IconName; children: ReactNode; primary?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className={primary ? 'pf-btn pf-primary' : 'pf-btn'} {...rest}>{icon && <Icon name={icon} size={16} decorative />}{children}</button>;
}

// ─────────────────────────────── 3D 預覽

function Preview3D({ p }: { p: Preview }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const css = getComputedStyle(el);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(css.getPropertyValue('--scene-bg').trim() || '#eef1ec');
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a948e, 2.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(1, -1.5, 2); scene.add(sun);
    const world = new THREE.Group(); world.rotation.x = -Math.PI / 2; scene.add(world); // 零件座標 z 朝上
    const own: THREE.Object3D[] = [], clones: THREE.Material[] = [];
    const add = (o: THREE.Object3D) => { world.add(o); own.push(o); };
    const { r, meshes, size } = p;
    // 外形（材質是全程式共用的，不能在這裡丟掉）
    const view = partView(r, meshes, 'forge');
    world.add(view.fixed, view.moving);
    // 會動端帶一點藍，看得出是哪一塊會轉
    view.moving.traverse((o) => { if (o instanceof THREE.Mesh && o.material instanceof THREE.MeshStandardMaterial) { const m = o.material.clone(); m.emissive = new THREE.Color(0x3a6cff); m.emissiveIntensity = 0.25; o.material = m; clones.push(m); } });
    const k = size;
    // 接點：小座標軸
    for (const f of Object.values(r.frames)) {
      const ax = new THREE.AxesHelper(k * 0.18);
      ax.position.set(...f.pos); ax.quaternion.set(f.rot[1], f.rot[2], f.rot[3], f.rot[0]);
      add(ax);
    }
    // 腳位：小球（電源紅、地黑、訊號藍、其他灰）
    const pinColor = (role: string) => (role === 'supply' || role === 'source' ? 0xc8322b : role === 'gnd' ? 0x222222 : role === 'nc' ? 0x999999 : role === 'motor' || role === 'bridge' ? 0xd9772f : 0x2b6cd9);
    for (const pin of r.pins) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(Math.max(0.0008, k * 0.012), 10, 8), new THREE.MeshBasicMaterial({ color: pinColor(pin.role) }));
      m.position.set(...pin.pos); add(m);
    }
    // 關節軸
    if (r.joint) {
      const a = new THREE.Vector3(...r.joint.axis).normalize();
      add(new THREE.ArrowHelper(a, new THREE.Vector3(...r.joint.pos).addScaledVector(a, -k * 0.4), k * 0.8, 0xb84a18, k * 0.08, k * 0.04));
    }
    const camera = new THREE.PerspectiveCamera(35, 1, k / 200, k * 50);
    camera.position.set(k * 1.3, k * 0.9, k * 1.5);
    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    let raf = 0;
    const fit = () => { const w = el.clientWidth || 300, h = el.clientHeight || 240; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); };
    const ro = new ResizeObserver(fit); ro.observe(el); fit();
    const loop = () => { orbit.update(); renderer.render(scene, camera); raf = requestAnimationFrame(loop); };
    loop();
    return () => {
      cancelAnimationFrame(raf); ro.disconnect(); orbit.dispose();
      disposeView(view); for (const m of clones) m.dispose();
      // 輔助線與腳位小球是這裡自己建的，幾何與材質都丟掉
      for (const o of own) o.traverse((x) => { const g = x as Partial<THREE.Mesh>; g.geometry?.dispose(); const m = g.material; if (Array.isArray(m)) m.forEach((y) => y.dispose()); else m?.dispose(); });
      renderer.dispose(); renderer.domElement.remove();
    };
  }, [p]);
  return <div className="pf-view" ref={host} role="img" aria-label="零件 3D 預覽：拖曳旋轉、滾輪縮放" />;
}

// ─────────────────────────────── 編輯區

function SpecRow({ k, p, set }: { k: string; p: ParamJson; set: (p: ParamJson) => void }) {
  const [up, setUp] = useState<{ source: string; value: string } | null>(null);
  const [text, setText] = useState<string | null>(null);
  const ai = p.source === AI_SOURCE, blank = p.value === null;
  const commit = (s: string) => { setText(null); const t = s.trim(); if (!t) return set({ ...p, value: null }); const v = Number(t); if (Number.isFinite(v)) set({ ...p, value: v }); };
  const upErr = up ? upgradeProblem({ source: up.source, value: Number(up.value) }) : null;
  return (
    <>
      <tr className={blank ? 'pf-blank' : ai ? 'pf-ai' : undefined}>
        <th scope="row" title={k}>{p.label}</th>
        <td><input className="pf-num" inputMode="decimal" aria-label={`${p.label}（${p.unit || '無單位'}）`} placeholder="待補" value={text ?? (p.value === null ? '' : String(+p.value.toPrecision(7)))}
          onChange={(e) => setText(e.target.value)} onBlur={(e) => text !== null && commit(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && commit(e.currentTarget.value)} /></td>
        <td className="pf-unit">{p.unit}</td>
        <td><select aria-label={`${p.label}的來源等級`} value={p.grade} onChange={(e) => set({ ...p, grade: e.target.value as Grade })}>{GRADES.map((g) => <option key={g} value={g}>{g}</option>)}</select> <GradeBadge grade={p.grade} /></td>
        <td><input className="pf-src" aria-label={`${p.label}的出處`} value={p.source} title={p.note ? `說明：${p.note}` : p.source} onChange={(e) => set({ ...p, source: e.target.value })} />
          {ai && !up && <button type="button" className="pf-link" onClick={() => setUp({ source: '', value: p.value === null ? '' : String(p.value) })}>對照規格書</button>}
        </td>
      </tr>
      {up && (
        <tr className="pf-up"><td colSpan={5}>
          <label>規格書網址或文件<input value={up.source} placeholder="https://… 或「某公司 2024 規格書 第 3 頁」" onChange={(e) => setUp({ ...up, source: e.target.value })} /></label>
          <label>規格書上的數值（{p.unit || '無單位'}）<input inputMode="decimal" value={up.value} onChange={(e) => setUp({ ...up, value: e.target.value })} /></label>
          <Btn icon="gradeB" disabled={!!upErr} title={upErr ?? undefined} onClick={() => { const r = upgradeParam({ spec: { [k]: p } } as unknown as PartSpecJson, k, { source: up.source, value: Number(up.value) }); if (!r.error) { set(r.json.spec[k]); setUp(null); } }}>確認，改成 B 級</Btn>
          <Btn icon="close" onClick={() => setUp(null)}>取消</Btn>
          {upErr && <span className="pf-hint">{upErr}</span>}
        </td></tr>
      )}
    </>
  );
}

function Editor({ json, setJson, mine, change, place }: { json: PartSpecJson; setJson: (f: (j: PartSpecJson) => PartSpecJson) => void } & Pick<ForgeProps, 'mine' | 'change' | 'place'>) {
  const checked = useMemo(() => validatePart(json), [json]);
  const prev = useMemo(() => previewOf(json), [json]);
  const [raw, setRaw] = useState<string | null>(null);
  const [rawErr, setRawErr] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  useEffect(() => setSaved(null), [json]);
  const errors = checked.issues.filter((i) => i.level === 'error'), warns = checked.issues.filter((i) => i.level === 'warn');
  const aiLeft = unverified(json), blanks = blanksOf(json);
  const exists = mine.some((m) => m.id === json.id);
  const fmt = (i: Issue) => `${i.path ? `${i.path}：` : ''}${i.msg}`;
  const setSpec = (k: string, p: ParamJson) => setJson((j) => ({ ...j, spec: { ...j.spec, [k]: p } }));
  return (
    <section className="pf-editor" aria-label="零件內容">
      {json.origin?.kind === 'ai' && (
        <div className="pf-banner pf-banner-ai" role="note"><Icon name="gradeD" size={18} decorative />
          <div><b>AI 生成的草稿，數值都還沒對照規格書（D 級）。</b>{aiLeft.length ? ` 還有 ${aiLeft.length} 筆是「${AI_SOURCE}」；按各列的「對照規格書」填出處後才會變成 B 級。` : ' 全部數值都已對照過。'}</div>
        </div>
      )}
      <div className="pf-split">
        <div className="pf-col">
          <div className="pf-grid">
            <label>名稱<input value={json.name} onChange={(e) => setJson((j) => ({ ...j, name: e.target.value }))} /></label>
            <label>型號<input value={json.model ?? ''} placeholder="（沒有可空白）" onChange={(e) => setJson((j) => { const { model: _m, ...rest } = j; return e.target.value ? { ...rest, model: e.target.value } : rest; })} /></label>
            <label>分類<select value={json.group} onChange={(e) => setJson((j) => ({ ...j, group: e.target.value as Group }))}>{GROUPS.map((g) => <option key={g}>{g}</option>)}</select></label>
            <label>種類<input value={devName(json.device)} readOnly title="種類決定接點、腳位與模擬方式；要換種類請重新從範本建立" /></label>
            <label className="pf-wide">說明<textarea rows={2} value={json.desc} onChange={(e) => setJson((j) => ({ ...j, desc: e.target.value }))} /></label>
          </div>
          <table className="pf-spec">
            <caption>規格數值{blanks.length ? `（${blanks.length} 筆待補）` : ''}</caption>
            <thead><tr><th scope="col">項目</th><th scope="col">數值</th><th scope="col">單位</th><th scope="col">等級</th><th scope="col">出處</th></tr></thead>
            <tbody>{Object.entries(json.spec).map(([k, p]) => <SpecRow key={k} k={k} p={p} set={(x) => setSpec(k, x)} />)}</tbody>
          </table>
          <details className="pf-fold" onToggle={(e) => { if ((e.target as HTMLDetailsElement).open) { setRaw(JSON.stringify(json, null, 1)); setRawErr(null); } }}>
            <summary>進階：直接編輯零件 JSON（外形、接點、腳位、關節）</summary>
            <textarea className="pf-raw" spellCheck={false} aria-label="零件 JSON" value={raw ?? ''} onChange={(e) => setRaw(e.target.value)} />
            <Btn icon="good" onClick={() => {
              let v: unknown;
              try { v = JSON.parse(raw ?? ''); } catch (e) { setRawErr(`不是 JSON：${(e as Error).message}`); return; }
              const o = v as Partial<PartSpecJson> | null;
              if (!o || typeof o !== 'object' || typeof o.name !== 'string' || !o.spec || typeof o.spec !== 'object' || !Array.isArray(o.shapes) || !o.frames || !o.mate) { setRawErr('至少要有 name、spec、shapes、frames、mate'); return; }
              setJson(() => o as PartSpecJson); setRawErr(null);
            }}>套用</Btn>
            {rawErr && <Msgs tone="bad" list={[rawErr]} />}
          </details>
        </div>
        <div className="pf-col pf-side">
          {typeof prev === 'string' ? <div className="pf-view pf-noview">{prev}</div> : <Preview3D p={prev} />}
          {typeof prev !== 'string' && (
            <dl className="pf-stats">
              <dt>重量</dt><dd>{kg(prev.mass)}{blanks.some((b) => b.key === 'mass') ? '（待補）' : ''}</dd>
              <dt>大小</dt><dd>約 {mmOf(prev.size)}</dd>
              <dt>接點</dt><dd>{Object.keys(prev.r.frames).length} 個</dd>
              <dt>腳位</dt><dd>{prev.r.pins.length ? prev.r.pins.map((p) => p.name).join('、') : '沒有'}</dd>
              <dt>關節</dt><dd>{prev.r.joint ? `${prev.r.joint.type === 'slide' ? '滑動' : '旋轉'}${prev.r.joint.range ? `，${num(prev.r.joint.range[0])}～${num(prev.r.joint.range[1])}` : ''}` : '沒有'}</dd>
            </dl>
          )}
          <div className="pf-check" aria-live="polite">
            {checked.ok ? <Msgs tone="good" list={['檢查通過，可以存檔']} /> : <Msgs tone="bad" list={errors.slice(0, 12).map(fmt).concat(errors.length > 12 ? [`還有 ${errors.length - 12} 個錯誤`] : [])} />}
            <Msgs tone="warn" list={warns.slice(0, 8).map(fmt)} />
          </div>
          <div className="pf-actions">
            <Btn primary icon="catMine" disabled={!checked.ok} title={checked.ok ? undefined : '先把錯誤改掉'} onClick={() => { const j = checked.part!; change((list) => [...list.filter((m) => m.id !== j.id), j], exists ? `更新零件「${j.name}」` : `新增零件「${j.name}」`); setSaved(exists ? '已更新「我的零件」' : '已存到「我的零件」'); }}>{exists ? '更新我的零件' : '存到我的零件'}</Btn>
            <Btn icon="exportFile" disabled={!checked.ok} onClick={() => download(partFileName([json]), partFileText([json]))}>匯出檔案</Btn>
            {place && <Btn icon="add" disabled={!checked.ok} onClick={() => place(checked.part!)}>放進機器人</Btn>}
          </div>
          {saved && <Msgs tone="good" list={[saved]} />}
        </div>
      </div>
    </section>
  );
}

// ─────────────────────────────── 三個入口

function MakeTab({ load }: { load: (j: PartSpecJson, notes?: string[]) => void }) {
  const [dev, setDev] = useState<string>('');
  const [name, setName] = useState('');
  const [from, setFrom] = useState('plate');
  const [msg, setMsg] = useState<string[]>([]);
  const keys = useMemo(() => Object.entries(TYPES).filter(([k]) => k !== PREVIEW_KEY).sort((a, b) => a[1].group.localeCompare(b[1].group, 'zh-Hant') || a[1].name.localeCompare(b[1].name, 'zh-Hant')), []);
  return (
    <div className="pf-tab">
      <h3><Icon name="add" size={16} decorative />從範本開始</h3>
      <p className="pf-hint">選種類，工坊會放好外形、接點與腳位；規格書上的數值留空讓你填，模擬需要但規格書不寫的值用 D 級假設並標明。</p>
      <div className="pf-row">
        <label>種類<select value={dev} onChange={(e) => setDev(e.target.value)}>{TEMPLATE_DEVICES.map((d) => <option key={d ?? ''} value={d ?? ''}>{devName(d)}</option>)}</select></label>
        <label>名稱<input value={name} placeholder={devName((dev || null) as DeviceKind | null)} onChange={(e) => setName(e.target.value)} /></label>
        <Btn primary icon="add" onClick={() => { const n = name.trim() || devName((dev || null) as DeviceKind | null); const r = fromDraft({ name: n, device: (dev || null) as DeviceKind | null, values: [] }, { id: newPartId(n), grade: 'D', source: ASSUME, origin: { kind: 'manual', at: todayIso() } }); load(r.json, r.notes); }}>建立</Btn>
      </div>
      <h3><Icon name="copy" size={16} decorative />複製現有零件</h3>
      <p className="pf-hint">把零件庫裡的零件轉成資料，再照你的需要改。引擎、ESP32、齒輪、萬向輪的行為寫在程式裡，不能複製。</p>
      <div className="pf-row">
        <label>零件<select value={from} onChange={(e) => setFrom(e.target.value)}>{keys.map(([k, t]) => <option key={k} value={k}>{t.group}｜{t.name}</option>)}</select></label>
        <Btn icon="copy" onClick={() => {
          const t = TYPES[from], ex = exportPart(from, t, { date: todayIso() });
          if (!ex.json) { setMsg(ex.problems); return; }
          setMsg([]);
          load({ ...ex.json, id: newPartId(t.name), name: `${t.name}（複製）`, origin: { kind: 'export', at: todayIso(), from } }, ex.notes);
        }}>複製</Btn>
      </div>
      <Msgs tone="bad" list={msg} />
    </div>
  );
}

function ImportTab({ load }: { load: (j: PartSpecJson, notes?: string[]) => void }) {
  const [text, setText] = useState('');
  const [dev, setDev] = useState('');
  const [name, setName] = useState('');
  const [source, setSource] = useState('');
  const [row, setRow] = useState(1);
  const [cands, setCands] = useState<(Candidate & { on: boolean })[] | null>(null);
  const [msgs, setMsgs] = useState<{ bad: string[]; info: string[] }>({ bad: [], info: [] });
  const [stl, setStl] = useState<{ buf: ArrayBuffer; file: string } | null>(null);
  const [scale, setScale] = useState(0.001);
  const [mat, setMat] = useState('pla');
  const [bundle, setBundle] = useState<{ name: string; part: PartSpecJson | null; errors: string[] }[]>([]);
  const device = (dev || null) as DeviceKind | null;

  const readFile = async (f: File) => {
    setMsgs({ bad: [], info: [] }); setBundle([]); setCands(null); setStl(null);
    if (f.size > 60_000_000) return setMsgs({ bad: ['檔案太大（最多約 60 MB）'], info: [] });
    if (/\.stl$/i.test(f.name)) { setStl({ buf: await f.arrayBuffer(), file: f.name }); setName(f.name.replace(/\.stl$/i, '')); return; }
    const t = await f.text();
    if (/\.json$/i.test(f.name) || /^\s*\{/.test(t)) return openJson(t);
    setText(t);
  };
  const openJson = (t: string) => {
    const r = parsePartFile(t);
    if (r.error) return setMsgs({ bad: [r.error], info: [] });
    if (r.results.length === 1 && r.results[0].ok) return load(r.results[0].part!);
    setBundle(r.results.map((c, i) => ({ name: c.part?.name ?? `第 ${i + 1} 個`, part: c.part, errors: c.issues.filter((x) => x.level === 'error').map((x) => `${x.path}：${x.msg}`) })));
  };
  const scan = () => {
    setMsgs({ bad: [], info: [] });
    const rows = parseTable(text);
    const list = rows.length >= 2 && rows[0].length >= 2 ? tableCandidates(rows, device, row) : extractSpecs(text, device);
    setCands(list.map((c) => ({ ...c, on: c.confidence === 'high' })));
    if (!list.length) setMsgs({ bad: ['找不到看得懂的數值；可以改用「從範本開始」自己填'], info: [] });
  };
  const create = () => {
    const picked = (cands ?? []).filter((c) => c.on);
    const src = source.trim();
    const values = candidatesToValues(picked, src || undefined);
    const n = name.trim() || devName(device);
    const r = fromDraft({ name: n, device, values, body: bodyFrom(values, device) }, {
      id: newPartId(n), grade: src ? 'B' : 'D', source: src || '使用者貼上的規格資料，未註明出處', origin: { kind: 'import', at: todayIso(), ...(src ? { from: src } : {}) },
    });
    load(r.json, r.notes);
  };
  return (
    <div className="pf-tab">
      <div className="pf-row">
        <label className="pf-file"><Icon name="importFile" size={16} decorative />選檔案（.rbpart.json、.stl、.csv、.txt）
          <input type="file" accept=".json,.stl,.csv,.tsv,.txt" onChange={(e) => { const f = e.target.files?.[0]; if (f) void readFile(f); e.target.value = ''; }} /></label>
      </div>
      <Msgs tone="bad" list={msgs.bad} /><Msgs tone="info" list={msgs.info} />
      {bundle.length > 0 && (
        <ul className="pf-list">{bundle.map((b, i) => (
          <li key={i}><b>{b.name}</b>{b.part ? <Btn icon="details" onClick={() => load(b.part!)}>開啟</Btn> : <Msgs tone="bad" list={b.errors.slice(0, 4)} />}</li>
        ))}</ul>
      )}
      {stl && (
        <div className="pf-box">
          <h3><Icon name="stl" size={16} decorative />{stl.file}</h3>
          <div className="pf-row">
            <label>名稱<input value={name} onChange={(e) => setName(e.target.value)} /></label>
            <label>檔案單位<select value={scale} onChange={(e) => setScale(Number(e.target.value))}><option value={0.001}>mm</option><option value={0.01}>cm</option><option value={0.0254}>英吋</option><option value={1}>m</option></select></label>
            <label>材料<select value={mat} onChange={(e) => setMat(e.target.value)}>{Object.entries(MATERIALS).map(([k, m]) => <option key={k} value={k}>{m.name}</option>)}</select></label>
            <Btn primary icon="add" onClick={() => {
              const n = name.trim() || 'STL 零件';
              const r = partFromStl(stl.buf, { id: newPartId(n), name: n, fileName: stl.file, scale, material: mat, date: todayIso() });
              if (!r.json) return setMsgs({ bad: r.problems, info: [] });
              setMsgs({ bad: [], info: [...r.problems, ...r.notes] });
              load(r.json, [...r.problems, ...r.notes]);
            }}>建立</Btn>
          </div>
        </div>
      )}
      <h3><Icon name="details" size={16} decorative />貼上規格表或規格書文字</h3>
      <p className="pf-hint">可以貼 CSV、從試算表複製的表格、Markdown 表格，或規格書的一段文字。工坊用固定規則找電壓、電流、扭力、轉速、重量、尺寸，你勾選確認後才建立零件。</p>
      <textarea className="pf-paste" rows={7} value={text} aria-label="規格表或規格書文字" placeholder={'例如：\nRated voltage 12 V\nNo-load speed 300 rpm\nStall torque 1.2 kg·cm\n……'} onChange={(e) => { setText(e.target.value); setCands(null); }} />
      <div className="pf-row">
        <label>種類<select value={dev} onChange={(e) => setDev(e.target.value)}>{TEMPLATE_DEVICES.map((d) => <option key={d ?? ''} value={d ?? ''}>{devName(d)}</option>)}</select></label>
        <label title="寬表格（一列一個型號）時用第幾列">資料列<input type="number" min={1} value={row} onChange={(e) => setRow(Math.max(1, Number(e.target.value) || 1))} /></label>
        <Btn icon="search" disabled={!text.trim()} onClick={scan}>找數值</Btn>
      </div>
      {cands && cands.length > 0 && (
        <div className="pf-box">
          <table className="pf-spec">
            <caption>找到的數值（勾選要用的；低信心的預設不勾）</caption>
            <thead><tr><th scope="col">用</th><th scope="col">項目</th><th scope="col">數值</th><th scope="col">單位</th><th scope="col">原文</th></tr></thead>
            <tbody>{cands.map((c, i) => (
              <tr key={i} className={c.confidence === 'low' ? 'pf-low' : undefined}>
                <td><input type="checkbox" aria-label={`使用${c.label}`} checked={c.on} onChange={(e) => setCands(cands.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))} /></td>
                <th scope="row">{c.label}{c.confidence === 'low' && <span className="pf-tag">不確定</span>}</th>
                <td><input className="pf-num" inputMode="decimal" aria-label={c.label} value={String(c.value)} onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) setCands(cands.map((x, j) => (j === i ? { ...x, value: v } : x))); }} /></td>
                <td className="pf-unit">{c.unit}</td>
                <td className="pf-quote" title={c.quote}>{c.quote}</td>
              </tr>
            ))}</tbody>
          </table>
          <div className="pf-row">
            <label>名稱<input value={name} placeholder={devName(device)} onChange={(e) => setName(e.target.value)} /></label>
            <label className="pf-wide">出處（規格書網址或文件名稱；填了數值記 B 級，沒填記 D 級）<input value={source} placeholder="https://… 或「某公司 XX 型 規格書 2024」" onChange={(e) => setSource(e.target.value)} /></label>
            <Btn primary icon="add" disabled={!cands.some((c) => c.on)} onClick={create}>確認並建立</Btn>
          </div>
        </div>
      )}
    </div>
  );
}

function AITab({ load }: { load: (j: PartSpecJson, notes?: string[]) => void }) {
  const [desc, setDesc] = useState('');
  const [sheet, setSheet] = useState('');
  const [urls, setUrls] = useState('');
  const [dev, setDev] = useState('auto');
  const [key, setKey] = useState(() => { try { return loadKey(); } catch { return ''; } });
  const [remember, setRemember] = useState(() => { try { return !!loadKey(); } catch { return false; } });
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState<AbortController | null>(null);
  const [out, setOut] = useState<{ bad: string[]; warn: string[]; info: string[] }>({ bad: [], warn: [], info: [] });
  const inp: AIInput = { description: desc, datasheet: sheet, urls: urls.split(/\s+/).filter(Boolean), ...(dev === 'auto' ? {} : { device: (dev || null) as DeviceKind | null }) };
  const probs = inputProblems(inp), kp = keyProblem(key);
  const cost = estimateCost(inp), dis = disclosure(inp);
  useEffect(() => { try { if (remember && !kp) saveKey(key); else if (!remember) forgetKey(); } catch { /* 瀏覽器停用儲存 */ } }, [remember, key, kp]);
  useEffect(() => setAgree(false), [desc, sheet, urls]);
  const send = async () => {
    const ac = new AbortController(); setBusy(ac); setOut({ bad: [], warn: [], info: [] });
    const name = desc.trim().slice(0, 20) || 'AI 零件';
    const r = await generatePart(inp, key, { id: newPartId(name), signal: ac.signal });
    setBusy(null); setAgree(false);
    const used = r.usage ? [`這次用了輸入 ${r.usage.input_tokens ?? '?'}、輸出 ${r.usage.output_tokens ?? '?'} 個 token`] : [];
    setOut({ bad: r.errors, warn: r.warnings, info: [...used, ...r.notes] });
    if (r.json) load(r.json, [...r.warnings, ...r.notes]);
  };
  return (
    <div className="pf-tab">
      <div className="pf-banner" role="note"><Icon name="info" size={18} decorative />
        <div>AI 只負責<b>從你給的資料裡摘錄數值</b>，不會、也不准自己補數字；資料沒寫的會留空讓你填。結果一律是 <GradeBadge grade="D" words />，來源寫「{AI_SOURCE}」，你附上規格書出處後才能改成 B 級。</div>
      </div>
      <label className="pf-wide">描述<textarea rows={3} value={desc} placeholder="例如：一顆 24 V、40 W 的無刷馬達配 10:1 行星減速機" onChange={(e) => setDesc(e.target.value)} /></label>
      <label className="pf-wide">規格書文字（建議貼上；不會自動截斷）<textarea rows={6} value={sheet} placeholder="把規格表那幾段貼在這裡" onChange={(e) => setSheet(e.target.value)} /></label>
      <div className="pf-row">
        <label className="pf-wide">規格書網址（選填，空白分隔，最多 3 個；會由 Anthropic 的伺服器去抓）<input value={urls} placeholder="https://…" onChange={(e) => setUrls(e.target.value)} /></label>
        <label>種類<select value={dev} onChange={(e) => setDev(e.target.value)}><option value="auto">讓 AI 判斷</option>{TEMPLATE_DEVICES.map((d) => <option key={d ?? ''} value={d ?? ''}>{devName(d)}</option>)}</select></label>
      </div>
      <fieldset className="pf-box">
        <legend><Icon name="link" size={16} decorative />Anthropic API 金鑰</legend>
        <div className="pf-row">
          <label className="pf-wide">金鑰<input type="password" autoComplete="off" spellCheck={false} value={key} placeholder="sk-ant-…" onChange={(e) => setKey(e.target.value)} /></label>
          <label className="pf-check1"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />記在這台電腦的瀏覽器</label>
          {key && <Btn icon="remove" onClick={() => { setKey(''); setRemember(false); try { forgetKey(); } catch { /* 無 */ } }}>清除金鑰</Btn>}
        </div>
        <p className="pf-hint">
          金鑰到 <a href="https://platform.claude.com" target="_blank" rel="noreferrer noopener">platform.claude.com</a> 的 Console 建立（跟 claude.ai 的訂閱是分開的帳號與帳單）。
          金鑰只放在送往 api.anthropic.com 的請求裡；勾「記住」會存在這個瀏覽器的 localStorage，用同一台電腦、同一個瀏覽器的人或網頁上的惡意程式都可能讀到，共用電腦請不要勾。
          {key && !kp && ` 目前：${maskKey(key)}`}
        </p>
        {kp && key && <Msgs tone="warn" list={[kp]} />}
      </fieldset>
      <details className="pf-fold">
        <summary>這次會送出什麼、大概多少錢</summary>
        <div className="pf-split2">
          <div><b>會送出</b><ul>{dis.sent.map((s) => <li key={s}>{s}</li>)}</ul></div>
          <div><b>不會送出</b><ul>{dis.notSent.map((s) => <li key={s}>{s}</li>)}</ul></div>
        </div>
        <p>費用估計：約 {cost.usdLow.toFixed(3)}～{cost.usdHigh.toFixed(3)} 美元（輸入約 {cost.inputTokens} token）。{cost.note}</p>
        <details><summary>完整的固定指示（{AI_MODEL}）</summary><pre className="pf-pre">{SYSTEM_PROMPT}</pre></details>
        <details><summary>完整的使用者訊息</summary><pre className="pf-pre">{userMessage(inp)}</pre></details>
      </details>
      <Msgs tone="bad" list={probs} />
      <div className="pf-row">
        <label className="pf-check1"><input type="checkbox" checked={agree} disabled={!!probs.length || !!kp} onChange={(e) => setAgree(e.target.checked)} />我看過上面要送出的內容，了解會用我的金鑰計費</label>
        {busy ? <Btn icon="stop" onClick={() => busy.abort()}>取消</Btn> : <Btn primary icon="run" disabled={!agree || !!probs.length || !!kp} onClick={() => void send()}>送出生成</Btn>}
        {busy && <span className="pf-hint" aria-live="polite">AI 正在摘錄，通常要幾十秒…</span>}
      </div>
      <Msgs tone="bad" list={out.bad} /><Msgs tone="warn" list={out.warn} /><Msgs tone="info" list={out.info} />
    </div>
  );
}

function MineTab({ mine, change, open }: { mine: readonly PartSpecJson[]; change: ForgeChange; open: (j: PartSpecJson) => void }) {
  if (!mine.length) return <div className="pf-tab"><p className="pf-hint">還沒有自訂零件。用上面的「建立」「匯入」或「用文字生成」做一個，存檔後會出現在這裡。</p></div>;
  return (
    <div className="pf-tab">
      <div className="pf-row"><Btn icon="exportFile" onClick={() => download(partFileName([...mine]), partFileText([...mine]))}>全部匯出成一個檔</Btn></div>
      <ul className="pf-list">{mine.map((j) => {
        const d = Object.values(j.spec).filter((p) => p.grade === 'D').length;
        return (
          <li key={j.id}>
            <Icon name={iconOfPart(j)} size={20} decorative />
            <div className="pf-li"><b>{j.name}</b>{j.model && <span className="pf-dim">{j.model}</span>}<span className="pf-dim">{j.group}・{devName(j.device)}{d ? `・${d} 筆 D 級` : ''}{j.origin?.kind === 'ai' ? '・AI 草稿' : ''}</span></div>
            <Btn icon="rename" onClick={() => open(j)}>編輯</Btn>
            <Btn icon="exportFile" onClick={() => download(partFileName([j]), partFileText([j]))}>匯出</Btn>
            <Btn icon="remove" onClick={() => { if (confirm(`從「我的零件」刪除「${j.name}」？已經放進機器人的不受影響。`)) change((l) => l.filter((x) => x.id !== j.id), `刪除零件「${j.name}」`); }}>刪除</Btn>
          </li>
        );
      })}</ul>
    </div>
  );
}

// ─────────────────────────────── 主元件

type Tab = 'make' | 'import' | 'ai' | 'mine';
const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: 'make', label: '手動建立', icon: 'add' }, { id: 'import', label: '匯入', icon: 'importFile' },
  { id: 'ai', label: '用文字生成', icon: 'details' }, { id: 'mine', label: '我的零件', icon: 'catMine' },
];

export function PartForge({ mine, change, place, close }: ForgeProps) {
  const [tab, setTab] = useState<Tab>('make');
  const [json, setJsonRaw] = useState<PartSpecJson | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const setJson = (f: (j: PartSpecJson) => PartSpecJson) => setJsonRaw((j) => (j ? f(j) : j));
  const load = (j: PartSpecJson, n: string[] = []) => { setJsonRaw(j); setNotes(n); };
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) close(); };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, [close]);
  return (
    <div className="pf-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="pf" role="dialog" aria-modal="true" aria-labelledby="pf-title">
        <header className="pf-head">
          <h2 id="pf-title"><Icon name="catMine" size={20} decorative />料件工坊</h2>
          <nav className="pf-tabs" role="tablist">
            {TABS.map((t) => <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : undefined} onClick={() => setTab(t.id)}><Icon name={t.icon} size={16} decorative />{t.label}{t.id === 'mine' && mine.length ? `（${mine.length}）` : ''}</button>)}
          </nav>
          <button type="button" className="pf-x" onClick={close}><Icon name="close" label="關閉料件工坊" /></button>
        </header>
        <div className="pf-body">
          {tab === 'make' && <MakeTab load={load} />}
          {tab === 'import' && <ImportTab load={load} />}
          {tab === 'ai' && <AITab load={load} />}
          {tab === 'mine' && <MineTab mine={mine} change={change} open={(j) => load(j)} />}
          {json && (
            <>
              <Msgs tone="info" list={notes.slice(0, 10)} />
              <Editor key={json.id} json={json} setJson={setJson} mine={mine} change={change} place={place} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
