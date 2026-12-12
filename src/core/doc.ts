/** 機器人文件：零件樹、連接、接線、程式。編輯器、物理、存檔都只看這一份 */
import { MATERIALS } from './materials.ts';
import { apply, axisAngle, combine, ID, IDENTITY, moveProps, mul, qnorm, type MassProps, type Pose, type Quat, type Vec3, ZERO } from './math.ts';
import { draw, on, type Override, type Param, type Rng } from './param.ts';
import { DRIVES } from './parts/drives.ts';
import { ELECTRONICS } from './parts/electronics.ts';
import { EXTRA } from './parts/extra.ts';
import { FEATURED } from './parts/featured.ts';
import { AUTOMOTIVE } from './parts/automotive.ts';
import { ACTUATORS2 } from './parts/actuators2.ts';
import { installParts, validatePart, type PartSpecJson } from './partSchema.ts';
import { mirrorFeatures, type Feature } from './features.ts';
import { STRUCTURE } from './parts/structure.ts';
import { corners, polyProblem, shapesProps, volume, type Meshes, type Poly, type Shape } from './shapes.ts';
import type { Built, Frame, PartType, Pin } from './types.ts';
import { sanitizeVars, type Mirror, type Var } from './vars.ts';

export const TYPES: Record<string, PartType> = { ...STRUCTURE, ...DRIVES, ...ELECTRONICS, ...EXTRA, ...FEATURED, ...AUTOMOTIVE, ...ACTUATORS2 };
/** 內建型號；料件工坊的自訂零件（u_ 開頭）不能覆蓋它們 */
export const BUILT_IN: ReadonlySet<string> = new Set(Object.keys(TYPES));

export interface PartInst {
  id: string;
  type: string;
  name: string;
  /** 接在哪個零件的哪個接點；null 是最上層 */
  parent: { part: string; frame: string } | null;
  /** 相對接點的位置與方向 */
  pos: Vec3;
  rot: Quat;
  /** 最上層零件鎖在世界上，不會動 */
  fixed?: boolean;
  material?: string;
  design?: Record<string, number>;
  over?: Record<string, Override>;
  poly?: Poly;
  mesh?: string;
  /** 加工板的孔、槽、凹槽、倒角（長度 m、角度 rad） */
  features?: Feature[];
}
export interface At { part: string; frame: string }
export type Link = { id: string } & (
  /** 兩顆齒輪（零件），belt 為同向 */
  | { kind: 'gear'; a: string; b: string; belt: boolean }
  /** 封閉連桿：兩個接點重合；weld 連方向也鎖住 */
  | { kind: 'pin'; a: At; b: At; weld: boolean }
  | { kind: 'spring'; a: At; b: At; k: number; c: number; rest: number }
  /** 引擎 → 變速箱 →（差速器）→ 一或兩個轉軸 */
  | { kind: 'drive'; engine: string; gearbox: string; diff: string | null; outputs: string[]; reverse: boolean }
  | { kind: 'fuel'; engine: string; tank: string }
);
export type LinkKind = Link['kind'];
/** 「零件.腳位」 */
export type Wire = readonly [string, string];

export interface Trial {
  seconds: number; pushAt: number; pushForce: number; /** 推的方向，0 為往前（度） */ pushDir: number; pushTime: number;
  /** 起始前傾角 rad */
  tilt: number;
  /** 主體傾斜、偏轉超過就算失敗（度）；0 不檢查 */
  maxTilt: number; maxTurn: number;
  /** 程式要印出 PASS 才算過 */
  needPass: boolean;
}
export interface Doc {
  format: 'robotbench';
  version: 2;
  name: string;
  parts: PartInst[];
  links: Link[];
  wires: Wire[];
  program: string;
  /** 程式語言：沒有就是 MicroPython；'cpp' 是 Arduino C++（模擬 API，見 notes/handoff/arduino.md） */
  lang?: 'py' | 'cpp';
  /** 切換語言前另一種語言的程式，切回來時還在 */
  otherProgram?: string;
  /** 各關節的起始角度（rad 或 m） */
  pose: Record<string, number>;
  /** 空氣阻力面積 Cd·A（m²）與重心組裝誤差（m，標準差） */
  /** cda：空氣阻力面積 m²；comSigma：重心組裝誤差 m；ambient：環境溫度 °C */
  env: { cda: number; comSigma: number; ambient: number };
  trial: Trial;
  meshes: Meshes;
  /** 使用者確認過、允許重疊的零件對 */
  allow: [string, string][];
  /** 使用者指定的線徑（AWG），鍵是「a.腳位|b.腳位」，順序同 wires；沒指定就自動選 */
  gauges?: Record<string, number>;
  /** 使用者自訂的零件群組，只影響結構樹的顯示 */
  groups?: { name: string; ids: string[] }[];
  /** 設計變數、綁在欄位上的算式（「零件.欄位」→ 算式）、左右對稱（b 跟著 a） */
  vars?: Var[];
  exprs?: Record<string, string>;
  mirrors?: Mirror[];
  /** 這台用到的自訂零件（料件工坊的零件 JSON）；檔案自己帶著，分享給別人也打得開 */
  partTypes?: PartSpecJson[];
}
export const DEFAULT_TRIAL: Trial = { seconds: 12, pushAt: 5, pushForce: 0, pushDir: 0, pushTime: 0.1, tilt: 0, maxTilt: 45, maxTurn: 0, needPass: false };
export const emptyDoc = (name = '未命名機器人'): Doc => ({ format: 'robotbench', version: 2, name, parts: [], links: [], wires: [], program: '', pose: {}, env: { cda: 0, comSigma: 0.0015, ambient: 25 }, trial: { ...DEFAULT_TRIAL }, meshes: {}, allow: [] });

export const DEFAULT_POLY: Poly = [[-0.05, -0.03], [0.05, -0.03], [0.05, 0], [0.02, 0.03], [-0.05, 0.03]];
/** 左右鏡射後的輪廓與加工特徵（對零件自己的 y = 0）。沒畫輪廓的用預設輪廓，它本身不對稱，所以也要寫出來 */
export function mirrorOutline(p: PartInst): Pick<PartInst, 'poly' | 'features'> {
  const usesPoly = TYPES[p.type]?.shape === 'poly', base = p.poly && !polyProblem(p.poly) ? p.poly : usesPoly ? DEFAULT_POLY : null;
  const poly = base ? [...base].reverse().map(([x, y]) => [x, -y] as const) : p.poly ? [...p.poly].reverse().map(([x, y]) => [x, -y] as const) : undefined;
  return { ...(poly ? { poly: poly as Poly } : {}), ...(p.features ? { features: mirrorFeatures(p.features, (base ?? p.poly ?? []).length || 1) } : {}) };
}

// ── 解析：型錄＋使用者的尺寸與數值 → 實際零件
export interface Resolved extends Built {
  part: PartInst;
  type: PartType;
  d: Record<string, number>;
  s: Record<string, number>;
  /** 這顆零件用到的全部規格（已套用覆寫），含由材料算出的重量與摩擦 */
  params: Record<string, Param>;
  mass: number;
  friction: number;
  pins: Pin[];
}
const { c } = on('2026-12-11');
export const designOf = (p: PartInst) => Object.fromEntries(Object.entries(TYPES[p.type].design).map(([k, f]) => {
  const v = p.design?.[k] ?? f.value;
  return [k, f.options ? v : Math.min(f.max, Math.max(f.min, f.int ? Math.round(v) : v))];
}));
function withOver(p: Param, o: Override | undefined): Param {
  if (!o) return p;
  const k = p.value ? o.value / p.value : 0;
  const tol = p.tol && 'range' in p.tol ? (k > 0 ? { range: [p.tol.range[0] * k, p.tol.range[1] * k] as [number, number] } : undefined) : p.tol;
  return { ...p, ...o, tol, note: undefined };
}

export function resolve(part: PartInst, meshes: Meshes = {}, rng?: Rng): Resolved {
  const type = TYPES[part.type], d = designOf(part), over = part.over ?? {};
  const mat = type.material ? MATERIALS[part.material ?? type.material] ?? MATERIALS[type.material] : undefined;
  const params: Record<string, Param> = Object.fromEntries(Object.entries(type.spec).map(([k, p]) => [k, withOver(p, over[k])]));
  const value = (p: Param) => (rng ? draw(p.value, p.tol, rng) : p.value);
  const s: Record<string, number> = Object.fromEntries(Object.entries(params).map(([k, p]) => [k, value(p)]));
  const built = type.build({ d, s, poly: part.poly && !polyProblem(part.poly) ? part.poly : DEFAULT_POLY, mesh: part.mesh ?? null, meshes, look: mat?.look ?? 'alu', features: part.features ?? [] });
  if (mat) {
    params.density = withOver(mat.density, over.density);
    s.density = value(params.density);
    if (!params.mass) {
      // 尺寸用標稱值，公差來自密度
      const kg = volume(built.shapes, meshes) * (d.fill ?? 1);
      const own = over.mass, byGrade = { A: 0.01, B: 0.05, C: 0.1, D: 0.4 };
      params.mass = own ? withOver(c('重量', kg * params.density.value, 'kg', '', { tol: { rel: byGrade[own.grade] } }), own) : c('重量', kg * params.density.value, 'kg', `體積 × ${mat.name}密度${(d.fill ?? 1) < 1 ? ' × 填充率' : ''}`, { tol: undefined });
      s.mass = own ? value(params.mass) : kg * s.density;
    }
  }
  if (!params.friction || built.joint) {
    // 有關節的零件，friction 是關節摩擦；接觸摩擦另外放
    const key = params.friction ? 'contact' : 'friction';
    params[key] = withOver(mat?.friction ?? MATERIALS.al.friction, over[key]);
    s[key] = value(params[key]);
  }
  return { ...built, part, type, d, s, params, mass: s.mass ?? 0, friction: part.type === 'caster' ? s.friction : s.contact ?? s.friction, pins: built.pins ?? [] };
}
export type ResolvedMap = Map<string, Resolved>;
export const resolveAll = (doc: Doc, rng?: Rng): ResolvedMap => new Map(doc.parts.map((p) => [p.id, resolve(p, doc.meshes, rng)]));

// ── 樹
export const partById = (doc: Doc, id: string) => doc.parts.find((p) => p.id === id);
export const childrenOf = (doc: Doc, id: string | null) => doc.parts.filter((p) => (p.parent?.part ?? null) === id);
export function subtree(doc: Doc, id: string): string[] {
  const out = [id];
  for (let i = 0; i < out.length; i++) for (const c of childrenOf(doc, out[i])) out.push(c.id);
  return out;
}
export function rootOf(doc: Doc, id: string): PartInst {
  let p = partById(doc, id)!;
  while (p.parent) p = partById(doc, p.parent.part)!;
  return p;
}
/** 由上往下的順序，父零件一定在前 */
/** 算機器人本身用的零件：不含牆、木塊這些沒有關節也沒有電子零件的獨立物件 */
export function robotParts(doc: Doc, R: ResolvedMap): string[] {
  const groups = childrenOf(doc, null).map((p) => subtree(doc, p.id)), real = groups.filter((g) => g.some((id) => R.get(id)!.joint || R.get(id)!.type.device));
  return (real.length ? real : groups).flat();
}
export function ordered(doc: Doc): PartInst[] {
  const kids = new Map<string | null, PartInst[]>();
  for (const p of doc.parts) { const k = p.parent?.part ?? null; kids.set(k, [...(kids.get(k) ?? []), p]); }
  const out: PartInst[] = [], visit = (id: string | null) => { for (const p of kids.get(id) ?? []) { out.push(p); visit(p.id); } };
  visit(null);
  return out;
}

// ── 位置
/** 關節轉了 q 之後，會動那一端相對零件本體的位置 */
export function jointPose(r: Resolved, q: number): Pose {
  const j = r.joint;
  if (!j || !q || j.type === 'ball') return IDENTITY;
  if (j.type === 'slide') return { pos: [j.axis[0] * q, j.axis[1] * q, j.axis[2] * q], rot: ID };
  const rot = axisAngle(j.axis, q), back = apply({ pos: ZERO, rot }, j.pos);
  return { pos: [j.pos[0] - back[0], j.pos[1] - back[1], j.pos[2] - back[2]], rot };
}
export interface Placed { body: Pose; out: Pose }
export const frameOf = (r: Resolved, name: string): Frame => r.frames[name] ?? { label: '原點', ...IDENTITY };
export const framePose = (r: Resolved, p: Placed, name: string): Pose => { const f = frameOf(r, name); return mul(f.moving ? p.out : p.body, f); };
export function placeAll(doc: Doc, R: ResolvedMap, pose: Record<string, number> = doc.pose): Map<string, Placed> {
  const out = new Map<string, Placed>();
  for (const p of ordered(doc)) {
    const r = R.get(p.id)!, up = p.parent ? framePose(R.get(p.parent.part)!, out.get(p.parent.part)!, p.parent.frame) : IDENTITY;
    const body = mul(up, p);
    out.set(p.id, { body, out: mul(body, jointPose(r, pose[p.id] ?? 0)) });
  }
  return out;
}
export const splitShapes = (r: Resolved): [Shape[], Shape[]] => [r.shapes.filter((s) => !s.moving), r.shapes.filter((s) => s.moving)];
/** 零件本體與會動端各自的重量分布（零件座標） */
export function partProps(r: Resolved, meshes: Meshes): [MassProps, MassProps] {
  const [fix, mov] = splitShapes(r), a = volume(fix, meshes), b = volume(mov, meshes), k = a + b > 0 ? r.mass / (a + b) : 0;
  return [shapesProps(fix, a * k, meshes), shapesProps(mov, b * k, meshes)];
}
export const FUEL_DENSITY = 740.1; // kg/m³，EPA MTE_GASOLINE
/** 油箱（或內建油箱的引擎）目前裝了多少公斤油 */
export function fuelOf(r: Resolved): number {
  if (r.d.fuel === undefined) return 0;
  const litres = r.s.tank ?? (() => { const t = Math.min(r.d.wall, r.d.x / 3, r.d.y / 3, r.d.z / 3); return (r.d.x - 2 * t) * (r.d.y - 2 * t) * (r.d.z - 2 * t) * 1000; })();
  return (litres / 1000) * FUEL_DENSITY * r.d.fuel;
}
/** 選定零件的總重、重心（世界座標）與慣量 */
export function massOf(doc: Doc, R: ResolvedMap, P: Map<string, Placed>, ids: Iterable<string>): MassProps {
  return combine([...ids].flatMap((id) => {
    const r = R.get(id)!, p = P.get(id)!, [a, b] = partProps(r, doc.meshes), kg = fuelOf(r);
    return [moveProps(a, p.body), moveProps(b, p.out), ...(kg ? [{ mass: kg, com: framePose(r, p, 'tank').pos, inertia: [0, 0, 0, 0, 0, 0] as MassProps['inertia'] }] : [])];
  }));
}
export function boundsOf(doc: Doc, R: ResolvedMap, P: Map<string, Placed>, ids: Iterable<string>) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const id of ids) {
    const r = R.get(id)!, p = P.get(id)!;
    for (const s of r.shapes) if (s.solid) for (const v of corners(s, doc.meshes)) { const w = apply(mul(s.moving ? p.out : p.body, s), v); for (let i = 0; i < 3; i++) { min[i] = Math.min(min[i], w[i]); max[i] = Math.max(max[i], w[i]); } }
  }
  return { min: min as unknown as Vec3, max: max as unknown as Vec3 };
}

// ── 讀檔：壞掉的資料丟掉，不讓整份文件失效
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const vec = (v: unknown): Vec3 => (Array.isArray(v) && v.length === 3 ? [num(v[0], 0), num(v[1], 0), num(v[2], 0)] : ZERO);
/** 讀檔時只留格式對的特徵；數字不合理的交給 machine() 擋下並列在 problems */
export function cleanFeatures(raw: unknown[]): Feature[] {
  const n = (x: unknown) => typeof x === 'number' && Number.isFinite(x), pt = (x: unknown) => Array.isArray(x) && x.length === 2 && x.every(n);
  const side = (x: unknown) => (x === 'bottom' ? 'bottom' : 'top') as 'top' | 'bottom';
  const depth = (f: Record<string, unknown>) => (f.through === true ? { through: true as const } : n(f.depth) ? { depth: f.depth as number, side: side(f.side) } : null);
  const out: Feature[] = [];
  for (const x of raw.slice(0, 200)) {
    const f = x as Record<string, unknown>;
    if (!f || typeof f !== 'object') continue;
    if (f.kind === 'hole' && pt(f.at) && n(f.d)) { const d = depth(f); if (d) out.push({ kind: 'hole', at: f.at as [number, number], d: f.d as number, ...d }); }
    else if (f.kind === 'slot' && pt(f.at) && n(f.len) && n(f.w)) { const d = depth(f); if (d) out.push({ kind: 'slot', at: f.at as [number, number], len: f.len as number, w: f.w as number, angle: n(f.angle) ? (f.angle as number) : 0, ...d }); }
    else if (f.kind === 'pocket' && Array.isArray(f.poly) && f.poly.length >= 3 && f.poly.length <= 200 && f.poly.every(pt) && n(f.depth)) out.push({ kind: 'pocket', poly: f.poly as Poly, depth: f.depth as number, side: side(f.side) });
    else if ((f.kind === 'chamfer' || f.kind === 'fillet') && n(f.r)) {
      const e = f.edge as unknown, ed = typeof e === 'number' && Number.isInteger(e) && e >= 0 ? e : e === 'top' || e === 'bottom' ? e : e && typeof e === 'object' && Number.isInteger((e as { feature?: unknown }).feature) ? { feature: (e as { feature: number }).feature, side: side((e as { side?: unknown }).side) } : null;
      if (ed !== null) out.push({ kind: f.kind, edge: ed, r: f.r as number });
    }
  }
  return out;
}

export function sanitizeDoc(raw: unknown): Doc {
  const r = raw as Partial<Doc> | null, base = emptyDoc();
  if (!r || r.format !== 'robotbench' || r.version !== 2 || !Array.isArray(r.parts)) throw new Error('不是 RobotBench 的機器人檔案，或版本不相容');
  // 自訂零件要先登錄成型號，下面才認得用到它們的零件；格式不對的丟掉（用到它的零件也會被略過，開檔時有提示）
  const partTypes = (Array.isArray(r.partTypes) ? r.partTypes : []).map((x) => validatePart(x)).flatMap((c) => (c.ok && c.part && !BUILT_IN.has(c.part.id) ? [c.part] : []));
  installParts(partTypes, TYPES, BUILT_IN);
  const seen = new Set<string>();
  let parts = r.parts.filter((p) => p && typeof p.id === 'string' && /^[\w-]+$/.test(p.id) && Object.hasOwn(TYPES, p.type) && !seen.has(p.id) && seen.add(p.id)).map((p): PartInst => ({
    ...p, name: String(p.name ?? TYPES[p.type].name), pos: vec(p.pos), rot: Array.isArray(p.rot) && p.rot.length === 4 ? qnorm(p.rot.map((x) => num(x, 0)) as unknown as Quat) : ID,
    parent: p.parent && typeof p.parent.part === 'string' ? { part: p.parent.part, frame: String(p.parent.frame ?? '') } : null,
    features: Array.isArray(p.features) ? cleanFeatures(p.features) : undefined,
    // 輪廓必須是 [x, y] 數字對的陣列；固定只認 true（"no" 之類的字串不算）
    poly: Array.isArray(p.poly) && p.poly.length >= 3 && p.poly.length <= 1000 && p.poly.every((v: unknown) => Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number' && Number.isFinite(x))) ? p.poly : undefined,
    fixed: p.fixed === true ? true : undefined,
    design: Object.fromEntries(Object.entries(isObj(p.design) ? p.design : {}).filter(([, v]) => Number.isFinite(v))),
    // 覆寫值的等級只認 A～D，其他一律當 D（假設）；來源、日期轉成文字
    over: Object.fromEntries(Object.entries(isObj(p.over) ? p.over : {}).filter(([, v]) => isObj(v) && Number.isFinite((v as { value?: unknown }).value)).map(([k, v]) => { const o = v as unknown as Record<string, unknown>; return [k, { ...(o as unknown as Override), grade: (['A', 'B', 'C', 'D'].includes(o.grade as string) ? o.grade : 'D') as Override['grade'], source: String(o.source ?? ''), date: String(o.date ?? '') }]; })),
  }));
  parts = parts.map((p) => (p.parent && !seen.has(p.parent.part) ? { ...p, parent: null } : p));
  // 互相當父零件的循環走不到最上層，會被丟掉
  parts = ordered({ ...base, parts });
  const ids = new Set(parts.map((p) => p.id)), okAt = (a: At) => a && ids.has(a.part);
  const linkIds = new Set<string>(), fin0 = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0;
  const links = (Array.isArray(r.links) ? r.links : []).filter((l) => l && typeof l.id === 'string' && /^[\w-]+$/.test(l.id) && !linkIds.has(l.id) && (
    l.kind === 'gear' ? ids.has(l.a) && ids.has(l.b) : l.kind === 'pin' ? okAt(l.a) && okAt(l.b) : l.kind === 'spring' ? okAt(l.a) && okAt(l.b) && fin0(l.k) && fin0(l.c) && typeof l.rest === 'number' && Number.isFinite(l.rest) : l.kind === 'drive' ? ids.has(l.engine) && ids.has(l.gearbox) && Array.isArray(l.outputs) && l.outputs.length > 0 && l.outputs.every((o) => ids.has(o)) && (l.diff === null || ids.has(l.diff)) : l.kind === 'fuel' ? ids.has(l.engine) && ids.has(l.tank) : false) && !!linkIds.add(l.id));
  const R = new Map(parts.map((p) => [p.id, new Set(resolve(p, r.meshes ?? {}).pins.filter((x) => x.role !== 'nc').map((x) => `${p.id}.${x.name}`))]));
  const real = (t: unknown) => typeof t === 'string' && !!R.get(t.slice(0, t.indexOf('.')))?.has(t);
  const wires: Wire[] = [];
  for (const w of Array.isArray(r.wires) ? r.wires : []) if (Array.isArray(w) && real(w[0]) && real(w[1]) && w[0] !== w[1] && !wires.some((x) => sameWire(x, w as unknown as Wire))) wires.push([w[0], w[1]]);
  return {
    ...base, name: String(r.name ?? base.name), parts, links, wires, program: String(r.program ?? ''), pose: Object.fromEntries(Object.entries(r.pose ?? {}).filter(([k, v]) => ids.has(k) && Number.isFinite(v))),
    env: { cda: num(r.env?.cda, 0), comSigma: num(r.env?.comSigma, base.env.comSigma), ambient: Math.max(-40, Math.min(80, num(r.env?.ambient, 25))) }, trial: cleanTrial(r.trial), meshes: Object.fromEntries(Object.entries(isObj(r.meshes) ? r.meshes : {}).filter(([, m]) => isObj(m) && (m as { tris?: unknown }).tris instanceof Float32Array)) as Meshes,
    ...(r.lang === 'py' || r.lang === 'cpp' ? { lang: r.lang } : {}),
    ...(typeof r.otherProgram === 'string' ? { otherProgram: r.otherProgram } : {}),
    allow: (Array.isArray(r.allow) ? r.allow : []).filter((a: unknown) => Array.isArray(a) && a.length === 2 && ids.has(a[0]) && ids.has(a[1])),
    groups: (Array.isArray(r.groups) ? r.groups : []).filter((g: unknown) => !!g && typeof (g as { name?: unknown }).name === 'string' && Array.isArray((g as { ids?: unknown }).ids)).map((g: { name: string; ids: unknown[] }) => ({ name: g.name.slice(0, 80), ids: g.ids.filter((x): x is string => typeof x === 'string' && ids.has(x)) })),
    ...sanitizeVars(r, ids),
    ...(partTypes.length ? { partTypes: partTypes.filter((j) => parts.some((p) => p.type === j.id)) } : {}),
    gauges: Object.fromEntries(wires.flatMap((w) => { const g = r.gauges?.[`${w[0]}|${w[1]}`] ?? r.gauges?.[`${w[1]}|${w[0]}`]; return typeof g === 'number' && AWG.includes(g) ? [[`${w[0]}|${w[1]}`, g]] : []; })),
  };
}
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** 試驗設定：每一欄套用介面（Batch.tsx）的範圍，壞掉的改回預設 */
function cleanTrial(t: unknown): Trial {
  const o = isObj(t) ? t : {}, D = DEFAULT_TRIAL, DEG = Math.PI / 180;
  const k = (key: keyof Trial, lo: number, hi: number) => { const v = o[key]; return typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : (D[key] as number); };
  return { seconds: k('seconds', 1, 120), pushAt: k('pushAt', 0, 120), pushForce: k('pushForce', 0, 100000), pushDir: k('pushDir', -360, 360), pushTime: k('pushTime', 0.001, 10), tilt: k('tilt', -45 * DEG, 45 * DEG), maxTilt: k('maxTilt', 0, 180), maxTurn: k('maxTurn', 0, 3600), needPass: o.needPass === true };
}
/** 線材表有的線徑，與 harness.ts 的 GAUGES 相同 */
const AWG = [26, 24, 22, 20, 18, 16, 14, 12, 10, 8, 6, 4, 2];
export const sameWire = (x: Wire, y: Wire) => (x[0] === y[0] && x[1] === y[1]) || (x[0] === y[1] && x[1] === y[0]);

// ── 檔案
const b64 = (a: Float32Array) => { const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };
const unb64 = (s: string) => new Float32Array(Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0)).buffer);
export const toJson = (doc: Doc) => JSON.stringify({ ...doc, meshes: Object.fromEntries(Object.entries(doc.meshes).map(([k, m]) => [k, { name: m.name, tris: b64(m.tris) }])) }, null, 1);
export function fromJson(text: string): Doc {
  const r = JSON.parse(text);
  // 網格壞掉的（不是物件、tris 不是 base64 字串）只丟那一筆
  const meshes = Object.entries(isObj(r.meshes) ? r.meshes : {}).flatMap(([k, m]) => { try { return isObj(m) && typeof m.tris === 'string' ? [[k, { name: String(m.name ?? k), tris: unb64(m.tris) }]] : []; } catch { return []; } });
  return sanitizeDoc({ ...r, meshes: Object.fromEntries(meshes) });
}
