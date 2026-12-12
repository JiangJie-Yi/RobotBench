/**
 * 結構樹用的分組：自動把零件分成子系統（左腿、右臂、軀幹、底盤、驅動、電源…），
 * 另外處理使用者自訂的群組。全部是純函式，不改傳進來的文件。
 */
import { riderOf } from './compile.ts';
import { fuelOf, ordered, robotParts, TYPES, type Doc, type ResolvedMap } from './doc.ts';

/** 使用者自訂群組；主工作階段會把 groups 加進 Doc */
export interface CustomGroup { name: string; ids: string[] }
export type GroupedDoc = Doc & { groups?: CustomGroup[] };

export interface Subsystem {
  /** 穩定的鍵，用來記住摺疊狀態 */
  key: string;
  name: string;
  /** 依零件樹由上往下的順序 */
  ids: string[];
}

/** 顯示順序；同時決定鍵 */
const ORDER = [
  ['body', '軀幹'], ['chassis', '底盤'], ['base', '底座'],
  ['armL', '左臂'], ['armR', '右臂'], ['arm', '手臂'], ['grip', '夾爪'],
  ['legL', '左腿'], ['legR', '右腿'], ['leg', '腿'],
  ['susp', '懸吊與轉向'], ['drive', '驅動'], ['power', '電源'], ['ctrl', '控制與感測'],
  ['world', '場地與物件'],
] as const;
export type SubsystemKey = (typeof ORDER)[number][0];
const NAME = Object.fromEntries(ORDER) as Record<SubsystemKey, string>;

const GRIP = /爪|夾|手指|固定指|活動指/;
const ARM = /肩|臂|肘|腕|手/;
const LEG = /髖|腿|膝|踝|腳|足/;
const SUSP = /避震器|懸吊|輪架|轉向/;
/** 這些鍵是「分支」：沒有名稱線索的結構件跟著父零件走 */
const BRANCH = new Set<SubsystemKey>(['armL', 'armR', 'arm', 'grip', 'legL', 'legR', 'leg', 'susp']);

const sideOf = (name: string) => (name.includes('左') ? 'L' : name.includes('右') ? 'R' : '');

/**
 * 每顆零件屬於哪個子系統。
 * 判斷順序：不屬於機器人的獨立物件 → 名稱裡的肢體字（只看關節或關節帶著的零件，避免「引擎腳」被當成腿）
 * → 懸吊與轉向 → 零件種類（電源、控制與感測、驅動）→ 跟著父零件的分支 → 機身。
 */
export function classify(doc: Doc, R: ResolvedMap): Map<string, SubsystemKey> {
  const robot = new Set(robotParts(doc, R)), list = ordered(doc), out = new Map<string, SubsystemKey>();
  const own = new Map<string, SubsystemKey | null>();
  for (const p of list) {
    const r = R.get(p.id), type = r?.type ?? TYPES[p.type], name = p.name;
    if (!robot.has(p.id)) { own.set(p.id, 'world'); continue; }
    const moves = !!r?.joint || (r ? riderOf(doc, R, p.id) !== null : false), s = sideOf(name);
    let k: SubsystemKey | null = null;
    if (moves && GRIP.test(name)) k = 'grip';
    else if (moves && LEG.test(name)) k = s === 'L' ? 'legL' : s === 'R' ? 'legR' : 'leg';
    else if (moves && ARM.test(name)) k = s === 'L' ? 'armL' : s === 'R' ? 'armR' : 'arm';
    else if (SUSP.test(name) || (r?.joint?.type === 'slide' && r.joint.stiffness > 0)) k = 'susp';
    else if (type?.group === '電源') k = 'power';
    else if (type?.group === '控制與感測' || type?.device === 'driver' || type?.device === 'busAdapter' || type?.device === 'shifter') k = 'ctrl';
    else if (type?.group === '引擎與傳動' || type?.group === '輪子' || (type?.group === '馬達' && !type.device?.endsWith('Servo'))) k = 'drive';
    own.set(p.id, k);
  }
  const keys = new Set([...own.values()].filter(Boolean));
  const legs = keys.has('legL') || keys.has('legR') || keys.has('leg');
  const wheels = keys.has('drive') || keys.has('susp');
  const body: SubsystemKey = legs ? 'body' : wheels ? 'chassis' : keys.has('arm') || keys.has('grip') ? 'base' : 'chassis';
  for (const p of list) {
    let k = own.get(p.id) ?? null;
    if (!k && p.parent) { const up = out.get(p.parent.part); if (up && BRANCH.has(up)) k = up; }
    out.set(p.id, k ?? body);
  }
  return out;
}

/** 自動分組，只回傳有零件的子系統，依固定順序 */
export function subsystems(doc: Doc, R: ResolvedMap): Subsystem[] {
  const k = classify(doc, R), by = new Map<SubsystemKey, string[]>();
  for (const p of ordered(doc)) { const g = k.get(p.id)!; by.set(g, [...(by.get(g) ?? []), p.id]); }
  return ORDER.filter(([key]) => by.has(key)).map(([key]) => ({ key, name: NAME[key], ids: by.get(key)! }));
}

/** 零件重量，含油箱裡的油 */
export const partMass = (R: ResolvedMap, id: string) => { const r = R.get(id); return r ? r.mass + fuelOf(r) : 0; };
export const groupMass = (R: ResolvedMap, ids: Iterable<string>) => { let m = 0; for (const id of ids) m += partMass(R, id); return m; };

/** 搜尋：名稱、零件種類名稱、型號、類別、編號；空白分開的每個字都要符合 */
export function matches(doc: Doc, R: ResolvedMap, q: string): Set<string> {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean), out = new Set<string>();
  for (const p of doc.parts) {
    const t = R.get(p.id)?.type ?? TYPES[p.type];
    const hay = `${p.name} ${t?.name ?? ''} ${t?.model ?? ''} ${t?.group ?? ''} ${p.id} ${p.type}`.toLowerCase();
    if (words.every((w) => hay.includes(w))) out.add(p.id);
  }
  return out;
}

// ── 列表操作
/** Shift 連選：畫面順序裡 a 到 b（含兩端）；a 不在畫面上就只選 b */
export function between(order: readonly string[], a: string | null, b: string): string[] {
  const i = a === null ? -1 : order.indexOf(a), j = order.indexOf(b);
  if (i < 0 || j < 0) return [b];
  return [...new Set(order.slice(Math.min(i, j), Math.max(i, j) + 1))];
}
/** 隱藏或顯示一批零件：全部都已隱藏就顯示，否則全部隱藏 */
export function toggleHidden(hidden: ReadonlySet<string>, ids: readonly string[]): Set<string> {
  const out = new Set(hidden), all = ids.length > 0 && ids.every((x) => hidden.has(x));
  for (const x of ids) if (all) out.delete(x); else out.add(x);
  return out;
}
/** 搜尋結果在零件樹裡要顯示的列：符合的零件加上它們的上層 */
export function withAncestors(doc: Doc, ids: Iterable<string>): Set<string> {
  const parent = new Map(doc.parts.map((p) => [p.id, p.parent?.part ?? null])), out = new Set<string>();
  for (const id of ids) { let x: string | null | undefined = id; while (x && !out.has(x)) { out.add(x); x = parent.get(x); } }
  return out;
}

// ── 自訂群組（回傳新文件；不存在的零件會被拿掉）
const groupsOf = (doc: Doc) => (doc as GroupedDoc).groups ?? [];
const withGroups = <D extends Doc>(doc: D, groups: CustomGroup[]): D => {
  const ids = new Set(doc.parts.map((p) => p.id));
  return { ...doc, groups: groups.map((g) => ({ name: g.name, ids: [...new Set(g.ids)].filter((x) => ids.has(x)) })) };
};
export const customGroups = (doc: Doc): CustomGroup[] => { const ids = new Set(doc.parts.map((p) => p.id)); return groupsOf(doc).map((g) => ({ ...g, ids: g.ids.filter((x) => ids.has(x)) })); };
/** 不和現有群組重名的名稱 */
export function freeName(doc: Doc, base = '我的群組') {
  const used = new Set(groupsOf(doc).map((g) => g.name));
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base} ${i}`)) return `${base} ${i}`;
}
export const addGroup = <D extends Doc>(doc: D, name: string, ids: readonly string[]): D => withGroups(doc, [...groupsOf(doc), { name: name.trim() || freeName(doc), ids: [...ids] }]);
export const renameGroup = <D extends Doc>(doc: D, i: number, name: string): D => withGroups(doc, groupsOf(doc).map((g, j) => (j === i && name.trim() ? { ...g, name: name.trim() } : g)));
export const removeGroup = <D extends Doc>(doc: D, i: number): D => withGroups(doc, groupsOf(doc).filter((_, j) => j !== i));
/** 把零件加進群組或從群組拿掉 */
export const addToGroup = <D extends Doc>(doc: D, i: number, ids: readonly string[]): D => withGroups(doc, groupsOf(doc).map((g, j) => (j === i ? { ...g, ids: [...g.ids, ...ids] } : g)));
export const dropFromGroup = <D extends Doc>(doc: D, i: number, ids: readonly string[]): D => withGroups(doc, groupsOf(doc).map((g, j) => (j === i ? { ...g, ids: g.ids.filter((x) => !ids.includes(x)) } : g)));
