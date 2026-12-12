/** 編輯動作。每個都回傳新文件，復原只要留住舊的那一份 */
import { boundsOf, childrenOf, framePose, mirrorOutline, partById, placeAll, resolve, resolveAll, subtree, TYPES, type Doc, type Link, type PartInst, type Wire } from './doc.ts';
import { axisAngle, cross, dot, ID, inv, len, mirrorY, mul, qmul, rotate, sub, type Pose, type Vec3 } from './math.ts';
import { DOWN } from './types.ts';

export const newId = (type: string, taken: ReadonlySet<string>) => { for (let i = 1; ; i++) if (!taken.has(`${type}${i}`)) return `${type}${i}`; };
const idsOf = (doc: Doc) => new Set(doc.parts.map((p) => p.id));
const pinPart = (t: string) => t.slice(0, t.indexOf('.'));
export const linkParts = (l: Link): string[] => (l.kind === 'gear' ? [l.a, l.b] : l.kind === 'pin' || l.kind === 'spring' ? [l.a.part, l.b.part] : l.kind === 'drive' ? [l.engine, l.gearbox, ...(l.diff ? [l.diff] : []), ...l.outputs] : [l.engine, l.tank]);
/** 選取裡只留最上面的，子零件會跟著走 */
export function tops(doc: Doc, ids: readonly string[]) {
  const set = new Set(ids);
  return ids.filter((id) => { let p = partById(doc, id)?.parent; while (p) { if (set.has(p.part)) return false; p = partById(doc, p.part)?.parent; } return true; });
}
export const withSubtrees = (doc: Doc, ids: readonly string[]) => [...new Set(ids.flatMap((id) => subtree(doc, id)))];
export const patch = (doc: Doc, id: string, f: (p: PartInst) => PartInst): Doc => ({ ...doc, parts: doc.parts.map((p) => (p.id === id ? f(p) : p)) });

/** 改尺寸或外形：原本貼著安裝面的那一面繼續貼著 */
export function reshape(doc: Doc, id: string, f: (p: PartInst) => PartInst): Doc {
  const a = partById(doc, id)!, b = f(a), ra = resolve(a, doc.meshes), rb = resolve(b, doc.meshes);
  const faces = (r: typeof ra): [string, Pose][] => [['', r.mate], ...Object.entries(r.frames).filter(([, x]) => !x.moving).map(([k, x]): [string, Pose] => [k, { pos: x.pos, rot: qmul(x.rot, DOWN) }])];
  const touch = faces(ra).find(([, m]) => { const w = mul(a, m); return Math.abs(w.pos[2]) < 1e-4 && rotate(w.rot, [0, 0, 1])[2] > 0.999; });
  const after = touch && faces(rb).find(([k]) => k === touch[0]);
  if (!after) return patch(doc, id, () => b);
  const l = mul(mul(a, touch[1]), inv(after[1]));
  return patch(doc, id, () => ({ ...b, pos: l.pos, rot: l.rot }));
}

/** 沒被用到的名稱：同類第二顆開始加編號 */
export function freeName(doc: Doc, base: string) {
  const names = new Set(doc.parts.map((p) => p.name)), stem = base.replace(/ \d+$/, '');
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${stem} ${i}`)) return `${stem} ${i}`;
}

export function addPart(doc: Doc, type: string, parent: PartInst['parent'], p: Pose, extra: Partial<PartInst> = {}): { doc: Doc; id: string } {
  const id = newId(type, idsOf(doc)), part: PartInst = { id, type, name: freeName(doc, TYPES[type].name), parent, pos: p.pos, rot: p.rot, ...extra };
  // 新的匯流排伺服自動給沒用過的 ID
  if (TYPES[type].device === 'busServo') { const used = new Set(doc.parts.filter((x) => TYPES[x.type].device === 'busServo').map((x) => x.design?.id ?? 1)); let n = 1; while (used.has(n)) n++; part.design = { ...part.design, id: n }; }
  return { doc: { ...doc, parts: [...doc.parts, part] }, id };
}

export function removeParts(doc: Doc, ids: readonly string[]): Doc {
  const gone = new Set(withSubtrees(doc, ids)), keep = (id: string) => !gone.has(id);
  return {
    ...doc, parts: doc.parts.filter((p) => keep(p.id)), wires: doc.wires.filter((w) => w.every((t) => keep(pinPart(t)))),
    // 差速器或其中一個輸出被刪掉時，整條傳動重設比較安全
    links: doc.links.filter((l) => linkParts(l).every(keep)), pose: Object.fromEntries(Object.entries(doc.pose).filter(([k]) => keep(k))), allow: doc.allow.filter((a) => a.every(keep)),
    // 算式、左右對稱、群組、量規也一起清掉；不然之後新零件拿到同一個 ID 會繼承舊的設定
    ...(doc.exprs ? { exprs: Object.fromEntries(Object.entries(doc.exprs).filter(([k]) => keep(k.slice(0, k.indexOf('.'))))) } : {}),
    ...(doc.mirrors ? { mirrors: doc.mirrors.filter((m) => keep(m.a) && keep(m.b)) } : {}),
    ...(doc.groups ? { groups: doc.groups.map((g) => ({ ...g, ids: g.ids.filter(keep) })) } : {}),
    ...(doc.gauges ? { gauges: Object.fromEntries(Object.entries(doc.gauges).filter(([k]) => k.split('|').every((t) => keep(pinPart(t))))) } : {}),
  };
}

/** 換到別的接點，世界位置不變（或給新的世界位置） */
export function attach(doc: Doc, id: string, parent: PartInst['parent'], world?: Pose): Doc {
  if (parent && subtree(doc, id).includes(parent.part)) return doc;
  const R = resolveAll(doc), P = placeAll(doc, R), w = world ?? P.get(id)!.body;
  const local = parent ? mul(inv(framePose(R.get(parent.part)!, P.get(parent.part)!, parent.frame)), w) : w;
  return patch(doc, id, (p) => ({ ...p, parent, pos: local.pos, rot: local.rot, fixed: parent ? undefined : p.fixed }));
}
/** 把零件移到世界座標的新位置 */
export const moveTo = (doc: Doc, id: string, world: Pose): Doc => attach(doc, id, partById(doc, id)!.parent, world);

export interface Chunk { name: string; parts: PartInst[]; links: Link[]; wires: Wire[]; pose: Record<string, number>; meshes: Doc['meshes'] }
/** 取出一塊：最上層零件改成相對第一個零件的位置 */
export function extract(doc: Doc, ids: readonly string[], name = ''): Chunk {
  const roots = tops(doc, ids), set = new Set(withSubtrees(doc, ids)), P = placeAll(doc, resolveAll(doc)), base = P.get(roots[0])!.body;
  const parts = doc.parts.filter((p) => set.has(p.id)).map((p) => { if (!roots.includes(p.id)) return p; const l = mul(inv(base), P.get(p.id)!.body); return { ...p, parent: null, fixed: undefined, pos: l.pos, rot: l.rot }; });
  parts.sort((a, b) => +(b.id === roots[0]) - +(a.id === roots[0]));
  const used = new Set(parts.map((p) => p.mesh));
  return {
    name: name || partById(doc, roots[0])!.name, parts, links: doc.links.filter((l) => linkParts(l).every((x) => set.has(x))), wires: doc.wires.filter((w) => w.every((t) => set.has(pinPart(t)))),
    pose: Object.fromEntries(Object.entries(doc.pose).filter(([k]) => set.has(k))), meshes: Object.fromEntries(Object.entries(doc.meshes).filter(([k]) => used.has(k))),
  };
}
/** 放進一塊；第一個零件放在 world，接到 parent。其餘最上層零件也接到同一處 */
export function insert(doc: Doc, c: Chunk, parent: PartInst['parent'], world: Pose): { doc: Doc; ids: string[] } {
  const taken = idsOf(doc), map = new Map<string, string>();
  for (const p of c.parts) { const id = newId(p.type, taken); taken.add(id); map.set(p.id, id); }
  const usedIds = new Set(doc.parts.filter((x) => TYPES[x.type].device === 'busServo').map((x) => x.design?.id ?? 1));
  let next = { ...doc, meshes: { ...doc.meshes, ...c.meshes }, parts: [...doc.parts] };
  const to = (id: string) => map.get(id)!, pin = (t: string) => `${to(pinPart(t))}${t.slice(t.indexOf('.'))}`;
  const R = resolveAll(doc), up = parent ? framePose(R.get(parent.part)!, placeAll(doc, R).get(parent.part)!, parent.frame) : { pos: [0, 0, 0] as const, rot: ID };
  for (const p of c.parts) {
    const l = p.parent ? p : mul(inv(up), mul(world, p));
    const q: PartInst = { ...p, id: to(p.id), name: freeName(next, p.name), parent: p.parent ? { part: to(p.parent.part), frame: p.parent.frame } : parent, pos: l.pos, rot: l.rot };
    if (TYPES[p.type].device === 'busServo') { let n = p.design?.id ?? 1; while (usedIds.has(n)) n = (n % 253) + 1; usedIds.add(n); q.design = { ...p.design, id: n }; }
    next.parts.push(q);
  }
  const lid = new Set(doc.links.map((l) => l.id));
  const links = c.links.map((l): Link => {
    const id = newId('l', lid); lid.add(id);
    if (l.kind === 'gear') return { ...l, id, a: to(l.a), b: to(l.b) };
    if (l.kind === 'pin' || l.kind === 'spring') return { ...l, id, a: { ...l.a, part: to(l.a.part) }, b: { ...l.b, part: to(l.b.part) } };
    if (l.kind === 'drive') return { ...l, id, engine: to(l.engine), gearbox: to(l.gearbox), diff: l.diff && to(l.diff), outputs: l.outputs.map(to) };
    return { ...l, id, engine: to(l.engine), tank: to(l.tank) };
  });
  next = { ...next, links: [...doc.links, ...links], wires: [...doc.wires, ...c.wires.map(([a, b]): Wire => [pin(a), pin(b)])], pose: { ...doc.pose, ...Object.fromEntries(Object.entries(c.pose).map(([k, v]) => [to(k), v])) } };
  return { doc: next, ids: [...map.values()] };
}
/** 原地旁邊複製一份，接在同一處 */
export function duplicate(doc: Doc, ids: readonly string[], shift = 0.02): { doc: Doc; ids: string[] } {
  const P = placeAll(doc, resolveAll(doc)), made: string[] = [];
  for (const id of tops(doc, ids)) { const w = P.get(id)!.body, r = insert(doc, extract(doc, [id]), partById(doc, id)!.parent, { pos: [w.pos[0] + shift, w.pos[1], w.pos[2]], rot: w.rot }); doc = r.doc; made.push(r.ids[0]); }
  return { doc, ids: made };
}

const SWAP: Record<string, string> = { left: 'right', right: 'left', outL: 'outR', outR: 'outL' };
const swapName = (s: string) => (s.includes('左') ? s.replace('左', '右') : s.replace('右', '左'));
/**
 * 左右鏡射複製：對 xz 平面（機器人的左右中線）。
 * 零件外形本身對自己的 xz 平面對稱，所以鏡射後仍是同一種零件；轉動關節的角度會反號。
 */
export function mirror(doc: Doc, ids: readonly string[]): { doc: Doc; ids: string[] } {
  const made: string[] = [], zero = placeAll(doc, resolveAll(doc), {});
  let out = doc;
  for (const top of tops(doc, ids)) {
    const src = subtree(doc, top), r = insert(out, extract(doc, [top]), partById(doc, top)!.parent, zero.get(top)!.body);
    out = r.doc;
    const order = extract(doc, [top]).parts.map((p) => p.id), to = new Map(order.map((id, i) => [id, r.ids[i]]));
    // 由上往下改成鏡射後的世界位置
    for (const id of src) {
      const p = partById(doc, id)!, nid = to.get(id)!, up = partById(out, nid)!.parent, R = resolveAll(out);
      const frame = up && SWAP[up.frame] && SWAP[up.frame] in R.get(up.part)!.frames ? SWAP[up.frame] : up?.frame;
      const parent = up ? { part: up.part, frame: frame! } : null, P = placeAll(out, R, {}), w = mirrorY(zero.get(id)!.body);
      const l = parent ? mul(inv(framePose(R.get(parent.part)!, P.get(parent.part)!, parent.frame)), w) : w;
      const d = p.design ?? {}, r0 = resolve(p, doc.meshes), turn = r0.joint?.type === 'hinge' && 'lo' in TYPES[p.type].design;
      const lo = r0.d.lo, hi = r0.d.hi;
      out = patch(out, nid, (x) => ({ ...x, parent, pos: l.pos, rot: l.rot, name: freeName({ ...out, parts: out.parts.filter((y) => y.id !== nid) }, swapName(p.name)), design: { ...x.design, ...(turn ? { lo: -hi, hi: -lo } : 'lo' in d ? { lo, hi } : {}) }, ...mirrorOutline(p) }));
      if (r0.joint?.type === 'hinge' && doc.pose[id]) out = { ...out, pose: { ...out.pose, [nid]: -doc.pose[id] } };
    }
    made.push(to.get(top)!);
  }
  return { doc: out, ids: made };
}

export const addLink = (doc: Doc, l: Link extends infer T ? (T extends unknown ? Omit<T, 'id'> : never) : never): Doc => ({ ...doc, links: [...doc.links, { ...l, id: newId('l', new Set(doc.links.map((x) => x.id))) } as Link] });
export const hasChildren = (doc: Doc, id: string) => childrenOf(doc, id).length > 0;

// ── 在任兩個零件之間加關節
export type JointKind = 'hinge' | 'slide' | 'ball' | 'servo';
/** 關節零件的型號與縮小後的預設尺寸：只是轉軸本身，不是一顆大零件 */
const JOINT_PARTS: Record<JointKind, { type: string; design: Record<string, number> }> = {
  hinge: { type: 'bearing', design: { r: 0.004, h: 0.003, shaft: 0.002, out: 0.003 } },
  slide: { type: 'slider', design: { r: 0.005, h: 0.012, rod: 0.002, out: 0.006, lo: -0.02, hi: 0.02 } },
  ball: { type: 'ballJoint', design: { r: 0.003, h: 0.003 } },
  servo: { type: 'servo', design: { r: 0.01, h: 0.012 } },
};
/** 兩顆零件外框的接觸中心；沒碰到就取兩個外框最近兩點的中點 */
export function contactCenter(doc: Doc, a: string, b: string): Vec3 {
  const R = resolveAll(doc), P = placeAll(doc, R), A = boundsOf(doc, R, P, [a]), B = boundsOf(doc, R, P, [b]);
  return [0, 1, 2].map((i) => { const lo = Math.max(A.min[i], B.min[i]), hi = Math.min(A.max[i], B.max[i]); return (lo + hi) / 2; }) as unknown as Vec3;
}
/** 和 moving 碰到或很靠近（gap 以內）的零件，最近的在前 */
export function neighbours(doc: Doc, moving: string, gap = 0.005): string[] {
  const R = resolveAll(doc), P = placeAll(doc, R), A = boundsOf(doc, R, P, subtree(doc, moving)), mine = new Set(subtree(doc, moving));
  const dist = (id: string) => { const B = boundsOf(doc, R, P, [id]); return Math.hypot(...[0, 1, 2].map((i) => Math.max(0, B.min[i] - A.max[i], A.min[i] - B.max[i]))); };
  return doc.parts.filter((p) => !mine.has(p.id) && R.get(p.id)!.shapes.some((s) => s.solid)).map((p) => [p.id, dist(p.id)] as const).filter(([, d]) => d <= gap).sort((x, y) => x[1] - y[1]).map(([id]) => id);
}
const zTo = (axis: Vec3) => { const z: Vec3 = [0, 0, 1], u = axis.map((v) => v / len(axis)) as unknown as Vec3, c = dot(z, u); if (c > 1 - 1e-9) return ID; if (c < -1 + 1e-9) return axisAngle([1, 0, 0], Math.PI); return axisAngle(cross(z, u), Math.acos(c)); };
/**
 * 讓 moving（連同裝在它上面的）可以相對 base 轉動或滑動：在 at 放一個關節零件裝在 base 上，moving 改裝到關節的活動端，世界位置不變。
 * axis 是世界座標的轉軸（滑軌是滑動方向）。servo 放的是「自訂伺服關節」，可以用程式控制。
 */
export function jointBetween(doc: Doc, moving: string, base: string, kind: JointKind, axis: Vec3, at = contactCenter(doc, moving, base)): { doc: Doc; id: string } | { error: string } {
  if (moving === base) return { error: '要選兩個不同的零件' };
  if (subtree(doc, moving).includes(base)) return { error: '另一顆零件裝在這顆上面；請改選比較末端的那一顆當作會動的' };
  const R = resolveAll(doc), P = placeAll(doc, R), rb = R.get(base)!, pb = P.get(base)!, spec = JOINT_PARTS[kind], world: Pose = { pos: at, rot: zTo(axis) };
  // 裝在 base 上離接觸點最近的接點，這樣 base 是伺服輸出盤時也會跟著動
  const frames = Object.keys(rb.frames), frame = frames.length ? frames.reduce((x, y) => (len(sub(framePose(rb, pb, x).pos, at)) <= len(sub(framePose(rb, pb, y).pos, at)) ? x : y)) : '';
  const parent = { part: base, frame }, local = mul(inv(framePose(rb, pb, frame)), world);
  const word = { hinge: '鉸鏈', slide: '滑軌', ball: '球關節', servo: '伺服關節' }[kind];
  const added = addPart(doc, spec.type, parent, local, { design: { ...spec.design }, name: freeName(doc, `${word}（${partById(doc, moving)!.name}）`) });
  const j = resolve(partById(added.doc, added.id)!, added.doc.meshes), out = Object.entries(j.frames).find(([, f]) => f.moving)![0];
  let d = attach(added.doc, moving, { part: added.id, frame: out }, P.get(moving)!.body);
  if (partById(d, moving)!.parent?.part !== added.id) return { error: '接不上：關節的活動端在這顆零件裡面' };
  d = { ...d, allow: [...d.allow, [added.id, base], [added.id, moving]] };
  return { doc: d, id: added.id };
}

// ── 在 3D 上點兩個面：貼上或對齊
export interface FacePick { id: string; point: Vec3; normal: Vec3 }
/** 把向量 a 轉到 b 的最小旋轉 */
function turn(a: Vec3, b: Vec3) {
  const u = a.map((v) => v / len(a)) as unknown as Vec3, w = b.map((v) => v / len(b)) as unknown as Vec3, c = dot(u, w);
  if (c > 1 - 1e-9) return ID;
  if (c < -1 + 1e-9) { const p = Math.abs(u[0]) < 0.9 ? cross(u, [1, 0, 0]) : cross(u, [0, 1, 0]); return axisAngle(p, Math.PI); }
  return axisAngle(cross(u, w), Math.acos(c));
}
/**
 * 移動 a 那顆零件（連同裝在上面的），讓點到的面 a 和面 b：
 * flush 面對面貼上，兩個點重合（gap 是兩面之間留的距離）；align 朝同方向、落在同一個平面上，只沿法線移動。
 * mount 為真時順便裝到 b 那顆上（離接觸點最近的接點），之後跟著它動。
 */
export function mateFaces(doc: Doc, a: FacePick, b: FacePick, how: 'flush' | 'align', gap = 0, mount = true): { doc: Doc } | { error: string } {
  if (a.id === b.id) return { error: '要點兩顆不同的零件' };
  if (subtree(doc, a.id).includes(b.id)) return { error: `「${partById(doc, b.id)!.name}」裝在要移動的零件上，不能貼到它；請先點會動的那一顆的末端` };
  const R = resolveAll(doc), P = placeAll(doc, R), w = P.get(a.id)!.body, n2 = b.normal.map((v) => v / len(b.normal)) as unknown as Vec3;
  const q = turn(a.normal, how === 'flush' ? (n2.map((v) => -v) as unknown as Vec3) : n2), rot = qmul(q, w.rot);
  const p1 = rotate(q, sub(a.point, w.pos));
  let pos: Vec3;
  if (how === 'flush') pos = [0, 1, 2].map((i) => b.point[i] + n2[i] * gap - p1[i]) as unknown as Vec3;
  else { const moved: Vec3 = [w.pos[0] + p1[0], w.pos[1] + p1[1], w.pos[2] + p1[2]], k = dot(sub(b.point, moved), n2) + gap; pos = [0, 1, 2].map((i) => w.pos[i] + n2[i] * k) as unknown as Vec3; }
  const world: Pose = { pos, rot };
  if (!mount) return { doc: moveTo(doc, a.id, world) };
  const rb = R.get(b.id)!, pb = P.get(b.id)!, frames = Object.keys(rb.frames), frame = frames.length ? frames.reduce((x, y) => (len(sub(framePose(rb, pb, x).pos, b.point)) <= len(sub(framePose(rb, pb, y).pos, b.point)) ? x : y)) : '';
  return { doc: attach(doc, a.id, { part: b.id, frame }, world) };
}

/** 把幾顆零件（各自連同裝在上面的）裝到 target 上離 near 最近的接點，世界位置不變；已經在 target 底下、或 target 裝在它上面的略過 */
export function mountOn(doc: Doc, ids: readonly string[], target: string, near: Vec3): Doc {
  const R = resolveAll(doc), P = placeAll(doc, R), rt = R.get(target), pt = P.get(target);
  if (!rt || !pt) return doc;
  const frames = Object.keys(rt.frames);
  const frame = frames.length ? frames.reduce((x, y) => (len(sub(framePose(rt, pt, x).pos, near)) <= len(sub(framePose(rt, pt, y).pos, near)) ? x : y)) : '';
  let out = doc;
  for (const id of ids) {
    if (id === target || subtree(doc, id).includes(target) || partById(doc, id)?.parent?.part === target) continue;
    const w = P.get(id);
    if (w) out = attach(out, id, { part: target, frame }, w.body);
  }
  return out;
}
