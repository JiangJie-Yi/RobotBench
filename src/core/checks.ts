/** 設計檢查。只說模型算得出來的事 */
import type { MainModule } from '@mujoco/mujoco';
import type { Analysis } from './circuit.ts';
import { G, compile, driveRatio, gearRatio, pitchRadius, riderOf } from './compile.ts';
import { boundsOf, massOf, resolveAll, subtree, type Doc, type Placed, type ResolvedMap } from './doc.ts';
import { apply, cross, dot, len, mul, rotate, sub, unit, type Vec3 } from './math.ts';
import { motorConstants } from './sim.ts';
import { corners, isClosed, polyProblem } from './shapes.ts';
import { harness } from './harness.ts';
import { strength } from './strength.ts';
import { DEVICE_SPEC } from './partSchema.ts';


export interface Finding { level: 'bad' | 'warn' | 'info'; text: string; parts: string[]; /** 介面可以直接修 */ fix?: 'ground' | 'allow' }

/** 2D 凸包 */
function hull(p: [number, number][]) {
  p = [...p].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const c = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), half = (q: [number, number][]) => { const h: [number, number][] = []; for (const x of q) { while (h.length > 1 && c(h[h.length - 2], h[h.length - 1], x) <= 1e-12) h.pop(); h.push(x); } h.pop(); return h; };
  return p.length < 3 ? p : [...half(p), ...half([...p].reverse())];
}
/** 重心到支撐邊界的最短距離，負的代表在外面 */
export function supportMargin(doc: Doc, R: ResolvedMap, P: Map<string, Placed>, ids: readonly string[], low: number) {
  const pts: [number, number][] = [];
  for (const id of ids) { const r = R.get(id)!, p = P.get(id)!; for (const s of r.shapes) if (s.solid) for (const v of corners(s, doc.meshes)) { const w = apply(mul(s.moving ? p.out : p.body, s), v); if (w[2] < low + 0.0015) pts.push([w[0], w[1]]); } }
  const h = hull(pts), com = massOf(doc, R, P, ids).com;
  if (h.length < 3) return -Infinity;
  let m = Infinity;
  h.forEach((a, i) => { const b = h[(i + 1) % h.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]); m = Math.min(m, ((b[0] - a[0]) * (com[1] - a[1]) - (b[1] - a[1]) * (com[0] - a[0])) / l); });
  return m;
}

export interface Holding { id: string; /** 目前姿勢下，撐住外側零件重量需要的力矩 */ need: number; rated: number; stall: number }
/** 每個有動力的關節要撐住多少重量（外側懸空、不動） */
export function holding(doc: Doc, R: ResolvedMap, P: Map<string, Placed>): Holding[] {
  const riders = new Map<string, string[]>();
  for (const p of doc.parts) { let j = riderOf(doc, R, p.id); while (j) { riders.set(j, [...(riders.get(j) ?? []), p.id]); j = riderOf(doc, R, j); } }
  return [...R.values()].filter((r) => r.joint?.type === 'hinge' && ['dcmotor', 'pwmServo', 'busServo'].includes(r.type.device ?? '') && riders.has(r.part.id)).map((r) => {
    const id = r.part.id, w = P.get(id)!.body, m = massOf(doc, R, P, riders.get(id)!), axis = unit(rotate(w.rot, r.joint!.axis));
    const need = Math.abs(dot(axis, cross(sub(m.com, apply(w, r.joint!.pos)), [0, 0, -G * m.mass])));
    return { id, need, stall: motorConstants(r.s).kt * r.s.stallCurrent - r.s.friction, rated: r.s.continuous ?? 0 };
  });
}

export function designChecks(doc: Doc, R: ResolvedMap, P: Map<string, Placed>, a: Analysis): Finding[] {
  const out: Finding[] = [], name = (id: string) => R.get(id)?.part.name ?? id, add = (level: Finding['level'], text: string, parts: string[] = [], fix?: Finding['fix']) => out.push({ level, text, parts, fix });
  const n = (v: number, d = 1) => v.toFixed(d);
  for (const root of doc.parts.filter((p) => !p.parent)) {
    const ids = subtree(doc, root.id), low = boundsOf(doc, R, P, ids).min[2];
    if (root.fixed) continue;
    if (low < -0.0005) add('bad', `「${root.name}」這一組有 ${n(-low * 1000)} mm 在地面以下`, [root.id], 'ground');
    else if (low > 0.002) add('info', `「${root.name}」這一組離地 ${n(low * 1000)} mm，開始時會掉下來`, [root.id], 'ground');
    else {
      const m = supportMargin(doc, R, P, ids, low);
      if (m === -Infinity) add('info', `「${root.name}」這一組只有一點或一線著地，放著會倒，要靠程式平衡`, [root.id]);
      else if (m < 0) add('warn', `「${root.name}」這一組的重心超出支撐範圍 ${n(-m * 1000)} mm，放著會倒`, [root.id]);
    }
  }
  for (const r of R.values()) {
    const p = r.part;
    if (r.type.shape === 'mesh') { const t = p.mesh ? doc.meshes[p.mesh]?.tris : undefined; if (!t) add('warn', `「${p.name}」還沒選 STL 檔，先用 20 mm 方塊代替`, [p.id]); else if (!isClosed(t)) add('warn', `「${p.name}」的 STL 不是封閉曲面，重量會算錯；請填實際重量`, [p.id]); }
    if (p.poly) { const e = polyProblem(p.poly); if (e) add('bad', `「${p.name}」的輪廓有問題：${e}`, [p.id]); }
    if (!(r.mass > 0)) add('bad', `「${p.name}」沒有重量`, [p.id]);
    if (r.joint?.range && doc.pose[p.id] !== undefined && (doc.pose[p.id] < r.joint.range[0] - 1e-6 || doc.pose[p.id] > r.joint.range[1] + 1e-6)) add('bad', `「${p.name}」的起始角度超出可動範圍`, [p.id]);
    if (r.type.device === 'engine') {
      if (r.d.fuel === undefined && !doc.links.some((l) => l.kind === 'fuel' && l.engine === p.id)) add('warn', `「${p.name}」沒有接油箱`, [p.id]);
      const driven = doc.links.some((l) => (l.kind === 'drive' && l.engine === p.id) || (l.kind === 'gear' && (riderOf(doc, R, l.a) === p.id || riderOf(doc, R, l.b) === p.id)));
      if (!driven && ![...R.keys()].some((id) => riderOf(doc, R, id) === p.id)) add('info', `「${p.name}」沒有接到任何東西，只會空轉`, [p.id]);
    }
  }
  for (const l of doc.links) {
    if (l.kind === 'gear') {
      const g = gearRatio(doc, R, l), ra = R.get(l.a)!, rb = R.get(l.b)!;
      if (!g) { add('bad', `「${name(l.a)}」和「${name(l.b)}」不能連動：兩顆都要裝在不同的轉軸上`, [l.a, l.b]); continue; }
      const A = P.get(l.a)!.body, B = P.get(l.b)!.body, z = rotate(A.rot, [0, 0, 1]), d = sub(B.pos, A.pos), along = Math.abs(dot(d, z)), dist = len(sub(d, [z[0] * dot(d, z), z[1] * dot(d, z), z[2] * dot(d, z)])), want = pitchRadius(R, l.a) + pitchRadius(R, l.b);
      if (Math.abs(dot(z, rotate(B.rot, [0, 0, 1]))) < 0.999) add('bad', `「${name(l.a)}」和「${name(l.b)}」的軸不平行`, [l.a, l.b]);
      else if (along > (ra.d.w + rb.d.w) / 2) add('bad', `「${name(l.a)}」和「${name(l.b)}」前後錯開了 ${n(along * 1000)} mm，碰不到`, [l.a, l.b]);
      else if (!l.belt && Math.abs(dist - want) > 0.0003) add('warn', `「${name(l.a)}」和「${name(l.b)}」中心距 ${n(dist * 1000, 2)} mm，正確值是 ${n(want * 1000, 2)} mm`, [l.a, l.b]);
      if (!l.belt && Math.abs(ra.d.module - rb.d.module) > 1e-7) add('bad', `「${name(l.a)}」和「${name(l.b)}」的模數不同，咬不起來`, [l.a, l.b]);
      if (l.belt && Math.abs(ra.d.pitch - rb.d.pitch) > 1e-7) add('bad', `「${name(l.a)}」和「${name(l.b)}」的節距不同`, [l.a, l.b]);
    } else if (l.kind === 'drive' && !driveRatio(doc, R, l)) add('bad', `「${name(l.engine)}」的傳動設定無效：輸出要選轉動關節`, [l.engine]);
    else if (l.kind === 'pin') {
      const f = (x: typeof l.a) => { const r = R.get(x.part)!, fr = r.frames[x.frame], p = P.get(x.part)!; return fr ? apply(fr.moving ? p.out : p.body, fr.pos) : p.body.pos; };
      const gap = len(sub(f(l.a), f(l.b)) as Vec3);
      if (gap > 0.001) add('warn', `「${name(l.a.part)}」和「${name(l.b.part)}」的接合點差 ${n(gap * 1000)} mm，開始時會被拉在一起`, [l.a.part, l.b.part]);
    }
  }
  const free = !doc.parts.some((p) => !p.parent && p.fixed);
  for (const h of holding(doc, R, P)) {
    if (h.need > h.stall) add('bad', `「${name(h.id)}」撐不住：這個姿勢要 ${n(h.need, 2)} N·m，堵轉也只有 ${n(h.stall, 2)} N·m${free ? '（以外側懸空計算）' : ''}`, [h.id]);
    else if (h.rated && h.need > h.rated) add('warn', `「${name(h.id)}」這個姿勢要 ${n(h.need, 2)} N·m，超過可長時間使用的 ${n(h.rated, 2)} N·m`, [h.id]);
  }
  // 供電：全部同時堵轉是最壞情況
  const worst = new Map<string, number>(), motors = [...R.values()].filter((r) => r.s.stallCurrent);
  for (const r of motors) {
    const id = r.part.id, feed = a.circuit.feeds[a.circuit.motors[id]?.driver ?? (r.type.device === 'dcmotor' ? '' : id)];
    if (!feed) continue;
    const key = feed.regulator ?? feed.batteries[0];
    worst.set(key, (worst.get(key) ?? 0) + r.s.stallCurrent);
  }
  for (const [id, i] of worst) { const lim = R.get(id)!.s.maxCurrent; if (i > lim) add('warn', `全部馬達同時堵轉要 ${n(i)} A，「${name(id)}」上限 ${n(lim)} A；實際用量看測試結果`, [id]); }
  for (const r of motors) { const d = a.circuit.motors[r.part.id]?.driver; if (d && r.s.stallCurrent > R.get(d)!.s.continuous) add('warn', `「${r.part.name}」堵轉 ${n(r.s.stallCurrent)} A，超過「${name(d)}」連續 ${R.get(d)!.s.continuous} A`, [r.part.id, d]); }
  // 自訂零件缺模擬一定要的規格（舊檔或手改的 JSON）：模型不出力，在這裡講清楚
  for (const r of R.values()) {
    const need = r.type.device && ['stepper', 'stepDriver', 'bldc', 'esc'].includes(r.type.device) ? DEVICE_SPEC[r.type.device] : undefined;
    const miss = need ? Object.keys(need).filter((k) => !Number.isFinite(r.s[k])) : [];
    if (miss.length) add('bad', `「${r.part.name}」缺規格 ${miss.join('、')}，模擬裡不會出力；請在料件工坊補上規格書數值`, [r.part.id]);
  }
  // 步進驅動器設定電流：超過不加散熱上限要散熱片；超過加散熱上限（檢流電阻決定）做不到
  for (const r of R.values()) if (r.type.device === 'stepDriver' && typeof r.d.amps === 'number') {
    const i = r.d.amps, cool = r.s.maxCurrentCooled, bare = r.s.maxCurrent;
    if (cool !== undefined && i > cool) add('bad', `「${r.part.name}」設定電流 ${n(i)} A 超過晶片上限 ${n(cool)} A（加散熱也做不到）`, [r.part.id]);
    else if (bare !== undefined && i > bare) add('warn', `「${r.part.name}」設定電流 ${n(i)} A 超過不加散熱的 ${n(bare)} A：要加散熱片或風扇，否則會過熱關斷（模擬照設定電流跑，看驅動板溫度）`, [r.part.id]);
  }
  // 結構強度：只放有問題的；略過清單在「結構強度」表
  out.push(...strength(doc, R, P).filter((f) => f.level !== 'info'));
  // 線材：設計階段沒有實測電流，用額定值估計（全部同時堵轉）時只給警告
  for (const h of harness(doc, R, P)) if (!h.ok) add(h.est ? 'warn' : 'bad', `線 ${h.wire}（${h.gauge}，${(h.length * 1000).toFixed(0)} mm）：${h.why.filter((w) => !w.startsWith('電流是')).join('；')}`, h.wire.split('|').map((t) => t.split('.')[0]));
  const rank = { bad: 0, warn: 1, info: 2 };
  return out.sort((x, y) => rank[x.level] - rank[y.level]);
}

export interface Clash { a: string; b: string; depth: number }
/** 零件互相穿過。軸插進輪轂、使用者允許的、齒輪嚙合不算 */
export function interference(mj: MainModule, doc: Doc): Clash[] {
  if (doc.parts.length < 2) return [];
  const R = resolveAll(doc), c = compile(doc, R, { separate: true }), m = mj.MjModel.from_xml_string(c.xml);
  if (!m) throw new Error('干涉檢查的模型無法建立');
  const d = new mj.MjData(m), found = new Map<string, Clash>(), key = (a: string, b: string) => [a, b].sort().join(' ');
  const ok = new Set([...doc.allow.map(([a, b]) => key(a, b)), ...doc.links.flatMap((l) => (l.kind === 'gear' ? [key(l.a, l.b)] : l.kind === 'pin' ? [key(l.a.part, l.b.part)] : []))]);
  for (const p of doc.parts) if (p.parent) { const r = R.get(p.parent.part)!, f = r.frames[p.parent.frame]; if (f?.shaft) ok.add(key(p.id, p.parent.part)); }
  try {
    mj.mj_kinematics(m, d); mj.mj_comPos(m, d); mj.mj_collision(m, d);
    const names = new Map(c.bodies.map((b) => [mj.mj_name2id(m, 1, b.name), b.parts[0]])), list = d.contact, shafts = new Set<number>();
    for (let i = 0, g; (g = mj.mj_name2id(m, 5, `shaft_${i}`)) >= 0; i++) shafts.add(g);
    const mount = new Map(doc.parts.map((p) => [p.id, p.parent?.part]));
    for (let i = 0; i < d.ncon; i++) {
      const k = list.get(i)!, a = names.get(m.geom_bodyid[k.geom1]), b = names.get(m.geom_bodyid[k.geom2]), depth = -k.dist;
      const through = (shafts.has(k.geom1) && mount.get(a ?? "") === b) || (shafts.has(k.geom2) && mount.get(b ?? "") === a);
      k.delete();
      if (!a || !b || depth < 0.0003 || through || ok.has(key(a, b))) continue;
      const o = found.get(key(a, b));
      if (!o || o.depth < depth) found.set(key(a, b), { a, b, depth });
    }
    list.delete();
  } finally { d.delete(); m.delete(); }
  return [...found.values()].sort((x, y) => y.depth - x.depth);
}
