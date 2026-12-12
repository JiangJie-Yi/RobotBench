/** 機器人文件 → MuJoCo 模型。重量、重心、慣量由自己算好再交給物理引擎 */
import { fuelOf, jointPose, ordered, partProps, placeAll, type Doc, type Link, type ResolvedMap } from './doc.ts';
import { combine, dot, mul, rotate, type MassProps, moveProps, type Pose, type Vec3, IDENTITY, unit } from './math.ts';
import { corners, triangulate, area, type Shape } from './shapes.ts';

export const TIMESTEP = 0.0005, G = 9.80665;
export const RIM = 0.0001;

export interface BodyInfo { name: string; parts: string[]; /** 這個剛體是哪顆零件的會動端 */ jointOf: string | null; root: string; fixed: boolean; props: MassProps }
export interface Compiled {
  xml: string;
  /** 依 XML 出現順序；MuJoCo 的剛體編號要用名稱查 */
  bodies: BodyInfo[];
  /** 零件 → 本體與會動端所在的剛體、在剛體裡的位置 */
  where: Map<string, { body: string; pose: Pose; out: string | null }>;
  /** 有順序的感測器 */
  sensors: { kind: 'gyro' | 'accel' | 'touch'; part: string }[];
}
export interface Ratio { engine: string; gearbox: string; outputs: { joint: string; sign: number }[]; final: number }

const f = (v: number) => (Math.abs(v) < 1e-12 ? '0' : String(+v.toPrecision(9)));
const v3 = (v: readonly number[]) => v.map(f).join(' ');
const pq = (p: Pose) => `pos="${v3(p.pos)}" quat="${v3(p.rot)}"`;

/** 這顆零件裝在哪個關節的會動端上；沒有就是 null */
export function riderOf(doc: Doc, R: ResolvedMap, id: string): string | null {
  let p = doc.parts.find((x) => x.id === id);
  while (p?.parent) { const up = p.parent; if (R.get(up.part)?.frames[up.frame]?.moving) return up.part; p = doc.parts.find((x) => x.id === up.part); }
  return null;
}
/** 關節軸在設計姿勢下的世界方向 */
const axisOf = (doc: Doc, R: ResolvedMap, id: string, P = placeAll(doc, R, {})): Vec3 => unit(rotate(P.get(id)!.body.rot, R.get(id)!.joint!.axis));

export interface GearRatio { a: string; b: string; /** qb = k·qa */ k: number; efficiency: number }
export const pitchRadius = (R: ResolvedMap, id: string) => { const r = R.get(id)!; return r.part.type === 'gear' ? (r.d.module * r.d.teeth) / 2 : (r.d.pitch * r.d.teeth) / (2 * Math.PI); };
export function gearRatio(doc: Doc, R: ResolvedMap, l: Link & { kind: 'gear' }): GearRatio | null {
  const a = riderOf(doc, R, l.a), b = riderOf(doc, R, l.b), ra = R.get(l.a), rb = R.get(l.b);
  if (!a || !b || a === b || !ra?.d.teeth || !rb?.d.teeth || R.get(a)!.joint!.type !== 'hinge' || R.get(b)!.joint!.type !== 'hinge') return null;
  const P = placeAll(doc, R, {}), same = Math.sign(dot(axisOf(doc, R, a, P), axisOf(doc, R, b, P))) || 1;
  return { a, b, k: ((l.belt ? 1 : -1) * same * ra.d.teeth) / rb.d.teeth, efficiency: Math.min(ra.s.efficiency, rb.s.efficiency) };
}
/** 輸出軸的正方向：讓一檔前進時輪子往 +x 滾；軸不在左右方向時取關節自己的正轉 */
export function driveRatio(doc: Doc, R: ResolvedMap, l: Link & { kind: 'drive' }): Ratio | null {
  if (!R.get(l.engine)?.joint || !l.outputs.length || l.outputs.some((o) => R.get(o)?.joint?.type !== 'hinge')) return null;
  const P = placeAll(doc, R, {}), first = axisOf(doc, R, l.outputs[0], P), base = (first[1] < -0.5 ? -1 : 1) * (l.reverse ? -1 : 1);
  return { engine: l.engine, gearbox: l.gearbox, final: l.diff ? R.get(l.diff)?.s.ratio ?? 1 : 1, outputs: l.outputs.map((joint) => ({ joint, sign: base * (dot(axisOf(doc, R, joint, P), first) < 0 ? -1 : 1) })) };
}

/** 世界上不動的剛體不用給重量；其餘至少給一點，避免空的轉軸讓計算失敗 */
function inertial(m: MassProps) {
  const p = m.mass > 1e-5 ? m : { mass: 1e-5, com: m.mass > 0 ? m.com : ([0, 0, 0] as Vec3), inertia: [1e-10, 1e-10, 1e-10, 0, 0, 0] as MassProps['inertia'] };
  const e = 1e-12 + 1e-7 * (p.inertia[0] + p.inertia[1] + p.inertia[2]);
  return `<inertial mass="${f(p.mass)}" pos="${v3(p.com)}" fullinertia="${v3([p.inertia[0] + e, p.inertia[1] + e, p.inertia[2] + e, p.inertia[3], p.inertia[4], p.inertia[5]])}"/>`;
}

export interface CompileOptions {
  /** 一開始就重疊、不算碰撞的剛體對 */
  exclude?: readonly (readonly [string, string])[];
  /** 這一台的重心組裝誤差 */
  comShift?: Vec3;
  /** 每顆零件各自獨立，只拿來檢查干涉 */
  separate?: boolean;
}

export function compile(doc: Doc, R: ResolvedMap, opt: CompileOptions = {}): Compiled {
  const bodies: BodyInfo[] = [], where: Compiled['where'] = new Map(), assets: string[] = [], sensors: Compiled['sensors'] = [];
  const kids = new Map<string, string[]>();
  const list = ordered(doc);
  const extra = new Map<string, string[]>();
  const props = new Map<string, MassProps[]>();
  const geoms = new Map<string, string[]>();
  const index = new Map<string, BodyInfo>();
  let meshes = 0, shafts = 0;
  const addBody = (name: string, parent: string | null, info: Omit<BodyInfo, 'name' | 'props' | 'parts'>) => {
    const b: BodyInfo = { name, ...info, parts: [], props: { mass: 0, com: [0, 0, 0], inertia: [0, 0, 0, 0, 0, 0] } };
    index.set(name, b); kids.set(name, []); extra.set(name, []); props.set(name, []); geoms.set(name, []);
    if (parent) kids.get(parent)!.push(name);
  };

  const mesh = (points: readonly Vec3[]) => { const name = `m${meshes++}`; assets.push(`<mesh name="${name}" vertex="${points.map(v3).join(' ')}"/>`); return name; };
  const geomXml = (s: Shape, pose: Pose, id: string): string[] => {
    const r = R.get(id)!, roll = r.s.rolling ? r.s.rolling * (s.kind === 'cyl' ? s.r : 0) : 0;
    // 引擎的接觸軟硬跟著物體重量走，預設值會讓夾爪陷進很輕的物體好幾 mm；輪胎維持預設的軟度
    const firm = r.type.group === '輪子' ? '' : ' solref="0.002 1" solimp="0.98 0.999 0.0005"';
    const tail = `priority="1" friction="${f(r.friction)} 0.005 ${f(roll || RIM)}"${roll ? ' condim="6"' : ''}${firm}`;
    // 軸會穿過安裝它的那片板子，干涉檢查時要認得出來
    const shaft = opt.separate && s.moving && Object.values(r.frames).some((x) => x.shaft);
    const one = (a: string, p = pose) => `<geom ${shaft ? `name="shaft_${shafts++}" ` : ""}${a} ${pq(p)} ${tail}/>`;
    switch (s.kind) {
      case 'box': return [one(`type="box" size="${v3(s.size.map((x) => x / 2))}"`)];
      case 'sphere': return [one(`type="sphere" size="${f(s.r)}"`)];
      case 'capsule': return [one(`type="capsule" size="${f(s.r)} ${f(s.h / 2)}"`)];
      case 'cyl': {
        if (!opt.separate || !s.ri) return [one(`type="cylinder" size="${f(s.r)} ${f(s.h / 2)}"`)];
        // 干涉檢查時把管壁拆成 16 片，中間是空的
        const n = 16, mid = (s.r + s.ri) / 2, half = Math.tan(Math.PI / n) * mid;
        return Array.from({ length: n }, (_, i) => { const a = (2 * Math.PI * i) / n; return one(`type="box" size="${f((s.r - s.ri!) / 2)} ${f(half)} ${f(s.h / 2)}"`, mul(pose, { pos: [Math.cos(a) * mid, Math.sin(a) * mid, 0], rot: [Math.cos(a / 2), 0, 0, Math.sin(a / 2)] })); });
      }
      case 'prism': {
        const convex = s.poly.every((a, i) => { const b = s.poly[(i + 1) % s.poly.length], c = s.poly[(i + 2) % s.poly.length]; return ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) * Math.sign(area(s.poly)) >= -1e-12; });
        const pieces = convex ? [s.poly] : triangulate(s.poly).map((t) => t.map((i) => s.poly[i]));
        return pieces.map((p) => meshGeom(p.flatMap(([x, y]): Vec3[] => [[x, y, s.h / 2], [x, y, -s.h / 2]])));
      }
      case 'mesh': return [meshGeom(corners(s, doc.meshes))];
    }
    function meshGeom(points: readonly Vec3[]) { return one(`type="mesh" mesh="${mesh(points)}"`); }
  };
  const addShapes = (body: string, pose: Pose, id: string, shapes: readonly Shape[]) => { for (const s of shapes) if (s.solid || (opt.separate && s.look === 'plug')) geoms.get(body)!.push(...geomXml(s, mul(pose, s), id)); };

  const P = placeAll(doc, R, opt.separate ? doc.pose : {});
  const jointXml = new Map<string, string>();
  for (const p of list) {
    const r = R.get(p.id)!;
    let body: string, pose: Pose;
    if (opt.separate || !p.parent) {
      body = `r_${p.id}`;
      pose = IDENTITY;
      addBody(body, null, { jointOf: null, root: p.id, fixed: !!p.fixed && !opt.separate });
    } else {
      const up = where.get(p.parent.part)!, fr = R.get(p.parent.part)!.frames[p.parent.frame] ?? { ...IDENTITY, label: '' };
      const carried = 'moving' in fr && fr.moving && up.out;
      body = carried ? up.out! : up.body;
      pose = mul(carried ? IDENTITY : up.pose, mul(fr, p));
    }
    const info = index.get(body)!;
    info.parts.push(p.id);
    const [a, b] = partProps(r, doc.meshes);
    addShapes(body, pose, p.id, r.shapes.filter((s) => !s.moving));
    props.get(body)!.push(moveProps(a, pose));
    let out: string | null = null;
    if (r.joint && !opt.separate) {
      out = `o_${p.id}`;
      addBody(out, body, { jointOf: p.id, root: info.root, fixed: false });
      const j = r.joint, engine = r.type.device === 'engine';
      addShapes(out, IDENTITY, p.id, r.shapes.filter((s) => s.moving));
      // 曲軸用自己的轉動慣量，反作用力與陀螺效應才會傳到車身
      props.get(out)!.push(engine ? { mass: b.mass, com: b.com, inertia: [r.s.inertia * 0.6, r.s.inertia * 0.6, r.s.inertia, 0, 0, 0] } : b);
      const range = j.range ? ` limited="true" range="${j.type === 'hinge' ? `${f((j.range[0] * 180) / Math.PI)} ${f((j.range[1] * 180) / Math.PI)}` : j.type === 'ball' ? `0 ${f((j.range[1] * 180) / Math.PI)}` : v3(j.range)}"` : '';
      const spring = j.stiffness ? ` stiffness="${f(j.stiffness)}"${j.type === 'ball' ? '' : ` springref="${f(j.type === 'hinge' ? (j.rest * 180) / Math.PI : j.rest)}"`}` : '';
      jointXml.set(out, `<body name="${out}" ${pq(pose)}><joint name="j_${p.id}" type="${j.type}" ${j.type === 'ball' ? '' : `axis="${v3(j.axis)}" `}pos="${v3(j.pos)}" armature="${f(j.armature)}" frictionloss="${f(j.friction)}" damping="${f(j.damping)}"${range}${spring}/>`);
    } else if (r.joint) { addShapes(body, jointPose(r, doc.pose[p.id] ?? 0), p.id, r.shapes.filter((s) => s.moving)); props.get(body)!.push(b); }
    where.set(p.id, { body, pose, out });

    if (r.type.device === 'imu') {
      const tilt = r.s.mountAngle / 2;
      extra.get(body)!.push(`<site name="s_${p.id}" ${pq(mul(pose, { pos: [-0.0026, -0.0001, 0.0015], rot: [Math.cos(tilt), 0, Math.sin(tilt), 0] }))}/>`);
      sensors.push({ kind: 'gyro', part: p.id }, { kind: 'accel', part: p.id });
    }
    if (r.type.device === 'switch') {
      extra.get(body)!.push(`<site name="s_${p.id}" type="box" size="${v3([r.d.x * 0.52, r.d.y * 0.52, r.d.z * 0.55])}" ${pq(mul(pose, { pos: [0, 0, r.d.z / 2], rot: [1, 0, 0, 0] }))}/>`);
      sensors.push({ kind: 'touch', part: p.id });
    }
    const kg = fuelOf(r);
    if (kg > 0 && !opt.separate) extra.get(body)!.push(`<body name="f_${p.id}" ${pq(mul(pose, r.frames.tank))}><inertial mass="${f(kg)}" pos="0 0 0" diaginertia="${v3([1, 1, 1].map(() => kg * 0.005))}"/></body>`);
  }

  // ── 連接
  const equality: string[] = [], tendon: string[] = [], exclude = new Set<string>();
  let sites = 0;
  const site = (a: { part: string; frame: string }) => {
    const w = where.get(a.part)!, fr = R.get(a.part)!.frames[a.frame] ?? { ...IDENTITY, label: '' }, carried = 'moving' in fr && fr.moving && w.out;
    const name = `p${sites++}`;
    extra.get(carried ? w.out! : w.body)!.push(`<site name="${name}" ${pq(carried ? fr : mul(w.pose, fr))}/>`);
    return { name, body: carried ? w.out! : w.body };
  };
  const skip = (a: string, b: string) => { if (a !== b) exclude.add([a, b].sort().join(' ')); };
  if (!opt.separate) for (const l of doc.links) {
    if (l.kind === 'gear') {
      const g = gearRatio(doc, R, l);
      if (!g) continue;
      equality.push(`<joint joint1="j_${g.b}" joint2="j_${g.a}" polycoef="0 ${f(g.k)} 0 0 0" solref="0.002 1" solimp="0.99 0.999 0.0001"/>`);
      skip(where.get(l.a)!.body, where.get(l.b)!.body);
    } else if (l.kind === 'pin') {
      const a = site(l.a), b = site(l.b);
      equality.push(`<${l.weld ? 'weld' : 'connect'} site1="${a.name}" site2="${b.name}" solref="0.003 1" solimp="0.98 0.999 0.0001"/>`);
      skip(a.body, b.body);
    } else if (l.kind === 'spring') {
      const a = site(l.a), b = site(l.b);
      tendon.push(`<spatial name="t_${l.id}" stiffness="${f(l.k)}" damping="${f(l.c)}" springlength="${f(Math.max(0, l.rest))}"><site site="${a.name}"/><site site="${b.name}"/></spatial>`);
    } else if (l.kind === 'drive') {
      const g = driveRatio(doc, R, l);
      // 離合器＝有上限的摩擦；係數與上限在模擬時依檔位和離合器改變
      if (g) tendon.push(`<fixed name="t_${l.id}" frictionloss="0.001" solreffriction="0.004 1" solimpfriction="0.98 0.999 0.001"><joint joint="j_${g.engine}" coef="1"/>${g.outputs.map((o) => `<joint joint="j_${o.joint}" coef="${f(-o.sign / g.outputs.length)}"/>`).join('')}</fixed>`);
    }
  }
  for (const [a, b] of opt.exclude ?? []) skip(a, b);
  // 共用關節的兩段不算碰撞。MuJoCo 會自動略過，但母件固定在世界上時不會，滑桿會頂住自己的外管
  for (const w of where.values()) if (w.out) skip(w.body, w.out);

  // ── 輸出
  const write = (name: string): string => {
    const b = index.get(name)!;
    bodies.push(b);
    const own = combine(props.get(name)!);
    b.props = own;
    const root = jointXml.get(name) ?? `<body name="${name}" ${pq(P.get(b.root)!.body)}>${b.fixed ? '' : '<freejoint/>'}`;
    const shift = opt.comShift, m = !jointXml.has(name) && !b.fixed && shift ? { ...own, com: [own.com[0] + shift[0], own.com[1] + shift[1], own.com[2] + shift[2]] as Vec3 } : own;
    return `${root}${b.fixed ? '' : inertial(m)}${geoms.get(name)!.join('')}${extra.get(name)!.join('')}${kids.get(name)!.map(write).join('')}</body>`;
  };
  const body = [...index.keys()].filter((n) => !jointXml.has(n)).map(write).join('\n');
  const sensorXml = sensors.map((s) => `<${s.kind === 'accel' ? 'accelerometer' : s.kind} site="s_${s.part}"/>`).join('');
  return {
    bodies, where, sensors,
    xml: `<mujoco model="robot"><option gravity="0 0 -${G}" timestep="${TIMESTEP}" integrator="implicitfast" cone="elliptic"/><size memory="64M"/>
${assets.length ? `<asset>${assets.join('')}</asset>` : ''}
<worldbody><geom name="floor" type="plane" size="500 500 1" friction="0.01 0.005 ${RIM}"/>
${body}
</worldbody>
${exclude.size ? `<contact>${[...exclude].map((e) => { const [a, b] = e.split(' '); return `<exclude body1="${a}" body2="${b}"/>`; }).join('')}</contact>` : ''}
${equality.length ? `<equality>${equality.join('')}</equality>` : ''}
${tendon.length ? `<tendon>${tendon.join('')}</tendon>` : ''}
${sensorXml ? `<sensor>${sensorXml}</sensor>` : ''}
</mujoco>`,
  };
}
