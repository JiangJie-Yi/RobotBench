/**
 * 數字驅動設計：變數表、欄位運算式、左右對稱。
 * applyVars 把運算式算出來寫進零件的 design、位置與角度；對稱的 b 跟著 a 走。
 * 解析器自己寫：只認數字、單位、變數、+ - * /、括號、min max sqrt sin cos。不用 eval、Function。
 */
import { childrenOf, framePose, mirrorOutline, ordered, partById, resolve, subtree, TYPES, type Doc, type PartInst, type Resolved } from './doc.ts';
import { fromEuler, IDENTITY, inv, mirrorY, mul, toEuler, type Pose, type Vec3 } from './math.ts';

// ── 文件欄位（主工作階段加進 Doc；這裡先用選填，舊檔沒有也能用）
export interface Var {
  name: string;
  /** 數字：用 unit 這個單位；字串：運算式，裡面沒寫單位的數字也當成 unit */
  value: number | string;
  unit: string;
  note: string;
}
export interface Mirror { a: string; b: string; axis: 'y' }
export interface VarFields { vars?: Var[]; exprs?: Record<string, string>; mirrors?: Mirror[] }
export type VarDoc = Doc & VarFields;
export interface VarError { key: string; text: string }

// ── 單位。換算係數都是定義值（SI；1 in = 25.4 mm 為 1959 年國際協定的定義），不是量測值
type Dim = 'len' | 'ang' | 'mass' | 'none' | string;
interface UnitDef { k: number; dim: Dim; label: string }
export const UNITS: Record<string, UnitDef> = {
  mm: { k: 0.001, dim: 'len', label: 'mm' }, cm: { k: 0.01, dim: 'len', label: 'cm' }, m: { k: 1, dim: 'len', label: 'm' }, in: { k: 0.0254, dim: 'len', label: '英寸' },
  deg: { k: Math.PI / 180, dim: 'ang', label: '度' }, rad: { k: 1, dim: 'ang', label: '弧度' },
  g: { k: 0.001, dim: 'mass', label: 'g' }, kg: { k: 1, dim: 'mass', label: 'kg' },
  '': { k: 1, dim: 'none', label: '沒有單位' }, '%': { k: 0.01, dim: 'none', label: '%' },
};
/** 運算式裡寫在數字後面的單位，° 和 deg 相同 */
const SUFFIX: Record<string, string> = { mm: 'mm', cm: 'cm', m: 'm', in: 'in', deg: 'deg', '°': 'deg', rad: 'rad', g: 'g', kg: 'kg', '%': '%' };
const DIM_NAME: Record<string, string> = { len: '長度', ang: '角度', mass: '重量', none: '沒有單位的數' };
const dimName = (d: Dim) => DIM_NAME[d] ?? `單位 ${d}`;
/** 零件欄位內部用 SI；在運算式裡用畫面上的單位（m → mm、rad → 度），和檢視窗一致 */
export function fieldUnit(si: string): UnitDef & { name: string } {
  if (si === 'm' || si === 'mm') return { ...UNITS.mm, name: 'mm' };
  if (si === 'rad' || si === '°r' || si === '°') return { ...UNITS.deg, name: 'deg' };
  if (si === '%') return { ...UNITS['%'], name: '%' };
  if (si === 'kg') return { ...UNITS.kg, name: 'kg' };
  if (!si) return { ...UNITS[''], name: '' };
  // 其他單位（N/m、V…）照原樣，同單位的變數 1:1 使用
  return { k: 1, dim: si, label: si, name: si };
}
const varUnit = (u: string): UnitDef => UNITS[u] ?? UNITS[''];

// ── 解析
const FUNCS: Record<string, { n: [number, number]; f: (a: number[]) => number }> = {
  min: { n: [1, 32], f: (a) => Math.min(...a) }, max: { n: [1, 32], f: (a) => Math.max(...a) },
  sqrt: { n: [1, 1], f: (a) => Math.sqrt(a[0]) }, sin: { n: [1, 1], f: (a) => Math.sin(a[0]) }, cos: { n: [1, 1], f: (a) => Math.cos(a[0]) },
};
export const MAX_LEN = 200, MAX_DEPTH = 24;
const RESERVED = new Set([...Object.keys(FUNCS), ...Object.keys(SUFFIX)]);
export type Node =
  | { t: 'num'; v: number; unit: string | null }
  | { t: 'ref'; name: string }
  | { t: 'neg'; a: Node }
  | { t: 'bin'; op: '+' | '-' | '*' | '/'; a: Node; b: Node }
  | { t: 'call'; fn: string; args: Node[] };
type Tok = { k: 'num'; v: number; at: number } | { k: 'id'; v: string; at: number } | { k: 'op'; v: string; at: number } | { k: 'end'; at: number };
export class ExprError extends Error {}
const ID_START = /[\p{L}_]/u, ID_PART = /[\p{L}\p{N}_]/u;

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const chars = [...src];
  while (i < chars.length) {
    const c = chars[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < chars.length && /[0-9]/.test(chars[j])) j++;
      if (chars[j] === '.') { j++; while (j < chars.length && /[0-9]/.test(chars[j])) j++; }
      // 10e3 這種寫法：e 後面要接數字，不然 e 是單位或變數的開頭
      if ((chars[j] === 'e' || chars[j] === 'E') && /[0-9+-]/.test(chars[j + 1] ?? '') && (/[0-9]/.test(chars[j + 1]) || /[0-9]/.test(chars[j + 2] ?? ''))) { j += 2; while (j < chars.length && /[0-9]/.test(chars[j])) j++; }
      const text = chars.slice(i, j).join('');
      if (text === '.' || chars[j] === '.') throw new ExprError(`第 ${i + 1} 個字附近的數字寫錯了：「${chars.slice(i, j + 1).join('')}」`);
      const v = Number(text);
      if (!Number.isFinite(v)) throw new ExprError(`數字太大：「${text}」`);
      out.push({ k: 'num', v, at: i });
      i = j;
      continue;
    }
    if (ID_START.test(c) || c === '°' || c === '%') {
      if (c === '°' || c === '%') { out.push({ k: 'id', v: c, at: i }); i++; continue; }
      let j = i + 1;
      while (j < chars.length && ID_PART.test(chars[j])) j++;
      out.push({ k: 'id', v: chars.slice(i, j).join(''), at: i });
      i = j;
      continue;
    }
    if ('+-*/(),'.includes(c)) { out.push({ k: 'op', v: c, at: i }); i++; continue; }
    throw new ExprError(`第 ${i + 1} 個字「${c}」不能用；只能用數字、變數、+ - * /、括號、min max sqrt sin cos`);
  }
  out.push({ k: 'end', at: chars.length });
  return out;
}

/** 把運算式解析成樹。語法錯誤丟 ExprError（繁體中文訊息） */
export function parse(src: string): Node {
  if (typeof src !== 'string') throw new ExprError('運算式要是文字');
  if (src.length > MAX_LEN) throw new ExprError(`運算式太長（上限 ${MAX_LEN} 字）`);
  if (!src.trim()) throw new ExprError('運算式是空的');
  const toks = lex(src);
  let i = 0, depth = 0;
  const peek = () => toks[i], isOp = (v: string) => { const t = toks[i]; return t.k === 'op' && t.v === v; };
  const where = (t: Tok) => (t.k === 'end' ? '結尾' : `第 ${t.at + 1} 個字`);
  const deeper = () => { if (++depth > MAX_DEPTH) throw new ExprError(`括號或正負號太多層（上限 ${MAX_DEPTH} 層）`); };
  function expr(): Node {
    let a = term();
    while (isOp('+') || isOp('-')) { const op = (toks[i++] as { v: '+' | '-' }).v; a = { t: 'bin', op, a, b: term() }; }
    return a;
  }
  function term(): Node {
    let a = unary();
    while (isOp('*') || isOp('/')) { const op = (toks[i++] as { v: '*' | '/' }).v; a = { t: 'bin', op, a, b: unary() }; }
    return a;
  }
  function unary(): Node {
    if (isOp('-') || isOp('+')) { const neg = isOp('-'); i++; deeper(); const a = unary(); depth--; return neg ? { t: 'neg', a } : a; }
    return primary();
  }
  function primary(): Node {
    const t = peek();
    if (t.k === 'num') {
      i++;
      const u = peek();
      if (u.k === 'id' && Object.hasOwn(SUFFIX, u.v)) { i++; return { t: 'num', v: t.v, unit: SUFFIX[u.v] }; }
      if (u.k === 'id') throw new ExprError(`「${u.v}」不是單位；數字後面只能接 ${Object.keys(SUFFIX).join('、')}，乘法要寫 *`);
      return { t: 'num', v: t.v, unit: null };
    }
    if (t.k === 'id') {
      i++;
      if (isOp('(')) {
        if (!Object.hasOwn(FUNCS, t.v)) throw new ExprError(`不能用「${t.v}」；函數只有 min、max、sqrt、sin、cos`);
        i++; deeper();
        const args: Node[] = [];
        if (!isOp(')')) { args.push(expr()); while (isOp(',')) { i++; args.push(expr()); } }
        if (!isOp(')')) throw new ExprError(`${where(peek())}：「${t.v}(」的括號沒有關上`);
        i++; depth--;
        const [lo, hi] = FUNCS[t.v].n;
        if (args.length < lo || args.length > hi) throw new ExprError(lo === hi ? `${t.v} 要剛好 ${lo} 個數` : `${t.v} 要 ${lo} 到 ${hi} 個數`);
        return { t: 'call', fn: t.v, args };
      }
      if (Object.hasOwn(FUNCS, t.v)) throw new ExprError(`「${t.v}」是函數，要寫成 ${t.v}(…)`);
      if (Object.hasOwn(SUFFIX, t.v)) throw new ExprError(`「${t.v}」是單位，要寫在數字後面，例如 10${t.v}`);
      return { t: 'ref', name: t.v };
    }
    if (isOp('(')) {
      i++; deeper();
      const a = expr();
      if (!isOp(')')) throw new ExprError(`${where(peek())}：括號沒有關上`);
      i++; depth--;
      return a;
    }
    if (t.k === 'end') throw new ExprError('運算式沒寫完');
    throw new ExprError(`${where(t)}看不懂「${t.v}」`);
  }
  const n = expr();
  const end = peek();
  if (end.k !== 'end') throw new ExprError(end.k === 'op' && end.v === ')' ? `${where(end)}：多了一個「)」` : `${where(end)}看不懂「${end.k === 'num' ? end.v : end.v}」，是不是少了 + - * /？`);
  return n;
}
/** 運算式用到的變數名稱 */
export function refs(n: Node, out = new Set<string>()): Set<string> {
  if (n.t === 'ref') out.add(n.name);
  else if (n.t === 'neg') refs(n.a, out);
  else if (n.t === 'bin') { refs(n.a, out); refs(n.b, out); }
  else if (n.t === 'call') n.args.forEach((a) => refs(a, out));
  return out;
}

/** 變數的值（SI）與單位種類 */
export interface Value { si: number; dim: Dim }
/**
 * 以「情境單位」u 計算：沒寫單位的數字、同種類的變數都換成 u；結果也是 u。
 * 例如欄位是 mm 時 legLen*2 + 10 就是 legLen 的毫米數乘 2 再加 10 mm。
 * sin、cos 裡面的角度用度。沒有單位的情境（比例、個數）裡，變數用 SI（m、rad、kg），所以 寬/間距 仍是對的比值。
 */
export function evaluate(n: Node, u: UnitDef, get: (name: string) => Value): number {
  const conv = (si: number, dim: Dim, what: string) => {
    if (dim === 'none') return si;
    if (u.dim === 'none') return si;
    if (dim !== u.dim) throw new ExprError(`${what}是${dimName(dim)}，不能用在${dimName(u.dim)}的地方`);
    return si / u.k;
  };
  const val = (x: number) => { if (!Number.isFinite(x)) throw new ExprError('算出來不是有限的數（太大或除以 0）'); return x; };
  switch (n.t) {
    case 'num': {
      if (n.unit === null) return n.v;
      const d = UNITS[n.unit];
      return conv(n.v * d.k, d.dim, `${n.v}${n.unit}`);
    }
    case 'ref': { const v = get(n.name); return conv(v.si, v.dim, `「${n.name}」`); }
    case 'neg': return -evaluate(n.a, u, get);
    case 'bin': {
      const a = evaluate(n.a, u, get), b = evaluate(n.b, u, get);
      if (n.op === '/' && b === 0) throw new ExprError('除以 0');
      return val(n.op === '+' ? a + b : n.op === '-' ? a - b : n.op === '*' ? a * b : a / b);
    }
    case 'call': {
      const args = n.args.map((a) => evaluate(a, n.fn === 'sin' || n.fn === 'cos' ? UNITS.deg : u, get));
      if (n.fn === 'sin' || n.fn === 'cos') args[0] *= UNITS.deg.k;
      if (n.fn === 'sqrt' && args[0] < 0) throw new ExprError('sqrt 裡面是負數');
      return val(FUNCS[n.fn].f(args));
    }
  }
}

// ── 變數表
export function nameProblem(name: string, others: readonly string[] = []): string | null {
  if (!name) return '名稱是空的';
  if (name.length > 32) return '名稱太長（上限 32 字）';
  if (!ID_START.test([...name][0]) || ![...name].every((c) => ID_PART.test(c))) return '名稱只能用文字、數字、底線，而且不能用數字開頭';
  if (RESERVED.has(name)) return `「${name}」是函數或單位的名字，請換一個`;
  if (others.includes(name)) return `已經有叫「${name}」的變數`;
  return null;
}
export const varKey = (name: string) => `var:${name}`;
export interface VarResult { values: Map<string, Value>; errors: VarError[] }
/** 算出全部變數；循環參照、不存在的變數、語法錯誤都回報，壞掉的變數不放進 values */
export function solveVars(vars: readonly Var[]): VarResult {
  const errors: VarError[] = [], byName = new Map<string, Var>(), values = new Map<string, Value>(), trees = new Map<string, Node>();
  const bad = new Set<string>();
  for (const v of vars) {
    const p = nameProblem(v.name, [...byName.keys()]);
    if (p) { errors.push({ key: varKey(v.name), text: p }); if (v.name && !byName.has(v.name)) bad.add(v.name); continue; }
    byName.set(v.name, v);
    if (!Object.hasOwn(UNITS, v.unit)) { errors.push({ key: varKey(v.name), text: `不認得的單位「${v.unit}」` }); bad.add(v.name); continue; }
    if (typeof v.value === 'string') {
      try { trees.set(v.name, parse(v.value)); } catch (e) { errors.push({ key: varKey(v.name), text: msg(e) }); bad.add(v.name); }
    } else if (!Number.isFinite(v.value)) { errors.push({ key: varKey(v.name), text: '值不是數字' }); bad.add(v.name); }
  }
  const state = new Map<string, 'busy' | 'done'>();
  function solve(name: string, path: string[]): Value | null {
    if (values.has(name)) return values.get(name)!;
    if (bad.has(name)) return null;
    const v = byName.get(name)!;
    if (state.get(name) === 'busy') {
      const loop = [...path.slice(path.indexOf(name)), name];
      throw new ExprError(`變數互相參照，算不出來：${loop.join(' → ')}`);
    }
    state.set(name, 'busy');
    const u = varUnit(v.unit);
    try {
      let si: number;
      if (typeof v.value === 'number') si = v.value * u.k;
      else {
        const t = trees.get(name)!;
        si = evaluate(t, u, (r) => {
          if (!byName.has(r) && !bad.has(r)) throw new ExprError(`沒有叫「${r}」的變數`);
          const got = solve(r, [...path, name]);
          if (!got) throw new ExprError(`「${r}」本身有錯，先修好它`);
          return got;
        }) * u.k;
      }
      const out = { si, dim: u.dim };
      values.set(name, out);
      return out;
    } finally { state.set(name, 'done'); }
  }
  for (const name of byName.keys()) {
    if (bad.has(name) || values.has(name)) continue;
    try { solve(name, []); } catch (e) { errors.push({ key: varKey(name), text: msg(e) }); bad.add(name); }
  }
  return { values, errors };
}
const msg = (e: unknown) => (e instanceof ExprError ? e.message : `算不出來：${e instanceof Error ? e.message : String(e)}`);

// ── 零件欄位
export type FieldKind = 'design' | 'pos' | 'world' | 'rot';
export interface FieldInfo { key: string; part: string; field: string; kind: FieldKind; label: string; si: string; min?: number; max?: number; int?: boolean }
const AX = ['x', 'y', 'z'] as const;
/** 解析「零件.欄位」：欄位是 design 的名稱，或 pos.x（相對安裝點的位置）、world.x（世界座標）、rot.x（相對安裝點的角度，度） */
export function fieldOf(doc: Doc, key: string): FieldInfo | string {
  const dot = key.indexOf('.');
  if (dot <= 0) return `「${key}」要寫成「零件.欄位」`;
  const part = key.slice(0, dot), field = key.slice(dot + 1), p = partById(doc, part);
  if (!p) return `找不到零件「${part}」`;
  const m = /^(pos|world|rot)\.([xyz])$/.exec(field);
  if (m) {
    const kind = m[1] as FieldKind, label = { pos: '安裝位置', world: '世界位置', rot: '安裝角度（繞）' }[m[1]]!;
    return { key, part, field, kind, label: `${label} ${m[2]}`, si: kind === 'rot' ? 'rad' : 'm' };
  }
  const f = Object.hasOwn(TYPES[p.type].design, field) ? TYPES[p.type].design[field] : undefined;
  if (!f) return `「${p.name}」沒有「${field}」這個尺寸`;
  if (f.options) return `「${p.name}」的「${f.label}」是選項，不能用運算式`;
  return { key, part, field, kind: 'design', label: f.label, si: f.unit, min: f.min, max: f.max, int: f.int };
}
/** 選取零件可以綁運算式的欄位 */
export function fieldsOf(doc: Doc, id: string): FieldInfo[] {
  const p = partById(doc, id);
  if (!p) return [];
  const keys = [...Object.entries(TYPES[p.type].design).filter(([, f]) => !f.options).map(([k]) => k), ...AX.map((a) => `pos.${a}`), ...AX.map((a) => `rot.${a}`), ...AX.map((a) => `world.${a}`)];
  return keys.map((k) => fieldOf(doc, `${id}.${k}`)).filter((f): f is FieldInfo => typeof f !== 'string');
}
/** 欄位目前的值（SI）；world 用全部關節歸零時的位置 */
export function fieldValue(doc: Doc, f: FieldInfo, world?: Map<string, Pose>): number {
  const p = partById(doc, f.part)!, i = AX.indexOf(f.field.slice(-1) as 'x');
  if (f.kind === 'design') return resolve(p, doc.meshes).d[f.field];
  if (f.kind === 'pos') return p.pos[i];
  if (f.kind === 'rot') return (toEuler(p.rot)[i] * Math.PI) / 180;
  const w = world ?? zeroPlace(doc);
  return w.get(f.part)!.pos[i];
}
function zeroPlace(doc: Doc): Map<string, Pose> {
  const R = new Map(doc.parts.map((p) => [p.id, resolve(p, doc.meshes)])), out = new Map<string, Pose>();
  for (const p of ordered(doc)) out.set(p.id, mul(upPose(R, out, p), p));
  return out;
}
const upPose = (R: Map<string, Resolved>, placed: Map<string, Pose>, p: PartInst): Pose =>
  p.parent && placed.has(p.parent.part) ? framePose(R.get(p.parent.part)!, { body: placed.get(p.parent.part)!, out: placed.get(p.parent.part)! }, p.parent.frame) : IDENTITY;

// ── 對稱
const mirrorKey = (m: Mirror) => `mirror:${m.a}>${m.b}`;
/** 兩棵零件樹形狀相同時，一顆一顆配對（同型號、同接點、子零件同順序），方便整條腿一次對稱 */
export function pairSubtrees(doc: Doc, a: string, b: string): Mirror[] | string {
  if (a === b) return '要選兩個不同的零件';
  if (subtree(doc, a).includes(b) || subtree(doc, b).includes(a)) return '一個裝在另一個上面，不能互相對稱';
  const out: Mirror[] = [];
  const walk = (x: string, y: string): string | null => {
    const px = partById(doc, x)!, py = partById(doc, y)!;
    if (px.type !== py.type) return `「${px.name}」和「${py.name}」型號不同`;
    out.push({ a: x, b: y, axis: 'y' });
    const kx = childrenOf(doc, x), ky = childrenOf(doc, y);
    if (kx.length !== ky.length) return `「${px.name}」和「${py.name}」上面裝的零件數不同`;
    for (let i = 0; i < kx.length; i++) { const e = walk(kx[i].id, ky[i].id); if (e) return e; }
    return null;
  };
  return walk(a, b) ?? out;
}
const SWAP: Record<string, string> = { left: 'right', right: 'left', outL: 'outR', outR: 'outL' };
/** b 的尺寸照抄 a；轉動關節的範圍反號（同 edit.ts 的 mirror）；匯流排伺服的 ID 保留 b 自己的 */
function mirroredDesign(a: PartInst, b: PartInst, meshes: Doc['meshes']): Pick<PartInst, 'design' | 'material' | 'poly' | 'mesh' | 'features'> {
  const t = TYPES[a.type], ra = resolve(a, meshes), turn = ra.joint?.type === 'hinge' && 'lo' in t.design;
  const design: Record<string, number> = { ...a.design };
  if (turn) { design.lo = -ra.d.hi; design.hi = -ra.d.lo; }
  if (t.device === 'busServo') { if (b.design?.id !== undefined) design.id = b.design.id; else delete design.id; }
  const o = mirrorOutline(a);
  return { design, material: a.material, mesh: a.mesh, poly: o.poly, features: o.features };
}

// ── 套用
const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
/**
 * 算全部運算式，寫進零件；對稱的 b 跟著 a。回傳新文件與錯誤（key：var:名稱、零件.欄位、mirror:a>b）。
 * 有錯的運算式不寫入，零件維持原值。重複套用結果相同。
 */
export function applyVars<D extends Doc>(doc: D & VarFields): { doc: D; errors: VarError[] } {
  const vars = doc.vars ?? [], exprs = doc.exprs ?? {}, mirrors = doc.mirrors ?? [];
  if (!vars.length && !Object.keys(exprs).length && !mirrors.length) return { doc, errors: [] };
  const { values, errors } = solveVars(vars);
  const known = new Set(vars.map((v) => v.name));
  const parts = new Map(doc.parts.map((p) => [p.id, { ...p, design: p.design && { ...p.design } }]));

  // 對稱的合法性：兩顆都在、型號相同、b 只能跟一個、b 不能是 a 的上層（之後再檢查互相依賴）
  const follow = new Map<string, Mirror>();
  for (const m of mirrors) {
    const pa = parts.get(m.a), pb = parts.get(m.b), err = (text: string) => errors.push({ key: mirrorKey(m), text });
    if (!pa || !pb) { err('對稱的零件不在了'); continue; }
    if (m.a === m.b) { err('不能和自己對稱'); continue; }
    if (pa.type !== pb.type) { err(`「${pa.name}」和「${pb.name}」型號不同，不能對稱`); continue; }
    if (follow.has(m.b)) { err(`「${pb.name}」已經跟著別的零件對稱`); continue; }
    follow.set(m.b, m);
  }

  // 1. 運算式 → 尺寸、安裝位置、角度；世界位置等擺放時再處理
  const worldSet = new Map<string, [number, number][]>(), rotSet = new Map<string, [number, number][]>();
  for (const [key, src] of Object.entries(exprs)) {
    const f = fieldOf({ ...doc, parts: [...parts.values()] }, key);
    if (typeof f === 'string') { errors.push({ key, text: f }); continue; }
    if (follow.has(f.part)) { errors.push({ key, text: `「${parts.get(f.part)!.name}」跟著對稱的零件走，請改另一邊` }); continue; }
    const u = fieldUnit(f.si);
    let v: number;
    try {
      v = evaluate(parse(src), u, (r) => {
        const got = values.get(r);
        if (got) return got;
        throw new ExprError(known.has(r) ? `「${r}」本身有錯，先修好它` : `沒有叫「${r}」的變數`);
      }) * u.k;
    } catch (e) { errors.push({ key, text: msg(e) }); continue; }
    const p = parts.get(f.part)!, i = AX.indexOf(f.field.slice(-1) as 'x');
    if (f.kind === 'design') {
      let w = f.int ? Math.round(v) : v;
      if (f.min !== undefined && f.max !== undefined && (w < f.min - 1e-12 || w > f.max + 1e-12)) {
        const show = (x: number) => `${+(x / u.k).toPrecision(6)}${u.name === 'deg' ? '°' : ` ${u.name}`}`.trim();
        errors.push({ key, text: `算出 ${show(w)}，超出「${f.label}」可用範圍 ${show(f.min)}～${show(f.max)}，先用最接近的值` });
        w = Math.min(f.max, Math.max(f.min, w));
      }
      p.design = { ...p.design, [f.field]: w };
    } else if (f.kind === 'pos') { const pos = [...p.pos] as [number, number, number]; pos[i] = v; p.pos = pos; }
    else if (f.kind === 'rot') rotSet.set(f.part, [...(rotSet.get(f.part) ?? []), [i, v]]);
    else worldSet.set(f.part, [...(worldSet.get(f.part) ?? []), [i, v]]);
  }
  for (const [id, list] of rotSet) {
    const p = parts.get(id)!, e = [...toEuler(p.rot)] as [number, number, number];
    for (const [i, v] of list) e[i] = (v * 180) / Math.PI;
    p.rot = fromEuler(e as unknown as Vec3);
  }

  // 2. 對稱的尺寸照抄（a 也可能跟著別人，所以照依賴順序）；a、b 互相跟隨的環要拒絕
  const designDone = new Set<string>(), designBusy = new Set<string>(), off = new Set<string>();
  const copyDesign = (b: string): boolean => {
    const m = follow.get(b);
    if (!m || designDone.has(b)) return true;
    if (designBusy.has(b)) return false;
    designBusy.add(b);
    const ok = copyDesign(m.a);
    designBusy.delete(b);
    if (!ok) return false;
    Object.assign(parts.get(b)!, mirroredDesign(parts.get(m.a)!, parts.get(b)!, doc.meshes));
    designDone.add(b);
    return true;
  };
  for (const [b, m] of follow) if (!copyDesign(b)) { errors.push({ key: mirrorKey(m), text: '對稱互相跟隨，形成循環' }); off.add(b); }

  // 擺放的依賴：零件 → 上層零件、b → a。會形成循環的對稱關掉並回報
  const list = () => [...parts.values()];
  const deps = (id: string) => [...(parts.get(id)!.parent ? [parts.get(id)!.parent!.part] : []), ...(follow.has(id) && !off.has(id) ? [follow.get(id)!.a] : [])];
  for (const [b, m] of follow) {
    if (off.has(b)) continue;
    const seen = new Set<string>(), stack = [m.a];
    let loop = false;
    while (stack.length) { const x = stack.pop()!; if (x === b) { loop = true; break; } if (seen.has(x) || !parts.has(x)) continue; seen.add(x); stack.push(...deps(x)); }
    if (loop) { errors.push({ key: mirrorKey(m), text: `「${parts.get(b)!.name}」的位置要靠「${parts.get(m.a)!.name}」才算得出來（裝在它下面），不能反過來對稱` }); off.add(b); }
  }

  // 3. 擺放：關節全部歸零，由上往下。世界位置的運算式與對稱在這裡換成安裝位置
  const R = new Map(list().map((p) => [p.id, resolve(p, doc.meshes)])), placed = new Map<string, Pose>(), poseOut = { ...doc.pose };
  const place = (id: string): Pose => {
    if (placed.has(id)) return placed.get(id)!;
    const p = parts.get(id)!;
    if (p.parent && parts.has(p.parent.part)) place(p.parent.part);
    const up = upPose(R, placed, p), m = follow.get(id);
    let local: Pose = { pos: p.pos, rot: p.rot };
    if (m && !off.has(id)) {
      const w = mirrorY(place(m.a));
      // 安裝在左右成對的接點時，換成另一側的接點（同 edit.ts）
      if (p.parent && SWAP[p.parent.frame] && parts.get(m.a)!.parent?.part === p.parent.part && parts.get(m.a)!.parent?.frame === p.parent.frame && SWAP[p.parent.frame] in R.get(p.parent.part)!.frames) {
        p.parent = { ...p.parent, frame: SWAP[p.parent.frame] };
        local = mul(inv(upPose(R, placed, p)), w);
      } else local = mul(inv(up), w);
      const ja = R.get(m.a)!.joint, q = doc.pose[m.a];
      if (fin(q) && ja) poseOut[id] = ja.type === 'hinge' ? -q : q;
      else delete poseOut[id];
    } else if (worldSet.has(id)) {
      const w = mul(up, local), pos = [...w.pos] as [number, number, number];
      for (const [i, v] of worldSet.get(id)!) pos[i] = v;
      local = mul(inv(up), { pos, rot: w.rot });
    }
    p.pos = local.pos; p.rot = local.rot;
    const body = mul(upPose(R, placed, p), local);
    placed.set(id, body);
    return body;
  };
  for (const p of ordered({ ...doc, parts: list() })) place(p.id);
  for (const id of worldSet.keys()) if (follow.has(id) && !off.has(id)) errors.push({ key: `${id}.world`, text: `「${parts.get(id)!.name}」跟著對稱的零件走，世界位置的運算式沒有用` });

  const out = doc.parts.map((p) => { const q = parts.get(p.id)!; return same(p, q) ? p : q; });
  return { doc: { ...doc, parts: out, pose: poseOut }, errors };
}
function same(a: PartInst, b: PartInst) {
  return a.pos.every((v, i) => Math.abs(v - b.pos[i]) < 1e-12) && a.rot.every((v, i) => Math.abs(v - b.rot[i]) < 1e-12) && JSON.stringify(a.design ?? {}) === JSON.stringify(b.design ?? {}) && a.parent?.frame === b.parent?.frame && a.material === b.material && a.poly === b.poly && a.mesh === b.mesh;
}

// ── 讀檔：壞掉的丟掉，不讓整份文件失效。主工作階段在 sanitizeDoc 裡呼叫
const KEY_RE = /^[\w-]+\.(?:[A-Za-z_]\w*|(?:pos|world|rot)\.[xyz])$/;
export function sanitizeVars(raw: unknown, partIds: ReadonlySet<string>): Required<VarFields> {
  const r = (raw ?? {}) as Record<string, unknown>, names: string[] = [];
  const vars: Var[] = (Array.isArray(r.vars) ? r.vars : []).flatMap((v: unknown) => {
    const x = v as Partial<Var> | null;
    if (!x || typeof x.name !== 'string' || nameProblem(x.name, names)) return [];
    const value = typeof x.value === 'number' ? (Number.isFinite(x.value) ? x.value : null) : typeof x.value === 'string' && x.value.length <= MAX_LEN ? x.value : null;
    if (value === null) return [];
    names.push(x.name);
    return [{ name: x.name, value, unit: typeof x.unit === 'string' && Object.hasOwn(UNITS, x.unit) ? x.unit : '', note: typeof x.note === 'string' ? x.note.slice(0, 500) : '' }];
  });
  const e = r.exprs && typeof r.exprs === 'object' && !Array.isArray(r.exprs) ? (r.exprs as Record<string, unknown>) : {};
  const exprs: Record<string, string> = Object.create(null);
  for (const k of Object.keys(e)) { const v = e[k]; if (KEY_RE.test(k) && partIds.has(k.slice(0, k.indexOf('.'))) && typeof v === 'string' && v.length <= MAX_LEN) exprs[k] = v; }
  const bs = new Set<string>();
  const mirrors: Mirror[] = (Array.isArray(r.mirrors) ? r.mirrors : []).flatMap((m: unknown) => {
    const x = m as Partial<Mirror> | null;
    if (!x || typeof x.a !== 'string' || typeof x.b !== 'string' || x.a === x.b || !partIds.has(x.a) || !partIds.has(x.b) || bs.has(x.b)) return [];
    bs.add(x.b);
    return [{ a: x.a, b: x.b, axis: 'y' as const }];
  });
  return { vars, exprs: { ...exprs }, mirrors };
}

// ── 編輯動作（給 Vars.tsx 用；都回傳新文件）
export const getVars = (doc: Doc): Required<VarFields> => { const d = doc as VarDoc; return { vars: d.vars ?? [], exprs: d.exprs ?? {}, mirrors: d.mirrors ?? [] }; };
export const withVars = (doc: Doc, f: Partial<VarFields>): Doc => ({ ...doc, ...getVars(doc), ...f }) as Doc;
export function freeVarName(doc: Doc, stem = 'x') { const taken = new Set(getVars(doc).vars.map((v) => v.name)); for (let i = 1; ; i++) if (!taken.has(`${stem}${i}`)) return `${stem}${i}`; }
/** 改變數名稱時，運算式裡的名稱一起換（只換整個名字，不換到別的變數的一部分） */
export function renameVar(doc: Doc, from: string, to: string): Doc {
  const { vars, exprs } = getVars(doc), swap = (s: string) => { try { if (!refs(parse(s)).has(from)) return s; } catch { return s; } return rewrite(s, from, to); };
  return withVars(doc, {
    vars: vars.map((v) => ({ ...v, name: v.name === from ? to : v.name, value: typeof v.value === 'string' ? swap(v.value) : v.value })),
    exprs: Object.fromEntries(Object.entries(exprs).map(([k, s]) => [k, swap(s)])),
  });
}
function rewrite(src: string, from: string, to: string) {
  const chars = [...src];
  let out = '', i = 0;
  while (i < chars.length) {
    if (ID_START.test(chars[i]) && !(i > 0 && /[0-9.]/.test(chars[i - 1]))) {
      let j = i + 1;
      while (j < chars.length && ID_PART.test(chars[j])) j++;
      const w = chars.slice(i, j).join('');
      out += w === from ? to : w;
      i = j;
    } else out += chars[i++];
  }
  return out;
}
/** 把欄位綁到運算式；空字串就解除 */
export function bind(doc: Doc, key: string, src: string): Doc {
  const { exprs } = getVars(doc), { [key]: _, ...rest } = exprs;
  return withVars(doc, { exprs: src.trim() ? { ...rest, [key]: src.trim() } : rest });
}
/** 欄位目前的值寫成運算式的文字（欄位的畫面單位） */
export function valueText(doc: Doc, f: FieldInfo) {
  const u = fieldUnit(f.si);
  return String(+(fieldValue(doc, f) / u.k).toPrecision(6));
}
/** 文件裡哪些欄位綁了運算式、哪些零件跟著對稱（給檢視窗標示用） */
export function bound(doc: Doc, id: string) {
  const { exprs, mirrors } = getVars(doc);
  return { fields: Object.keys(exprs).filter((k) => k.startsWith(`${id}.`)).map((k) => k.slice(id.length + 1)), follows: mirrors.find((m) => m.b === id)?.a ?? null };
}
