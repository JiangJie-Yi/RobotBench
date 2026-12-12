/**
 * 通用模擬：物理＋電路＋動力＋感測器。任何機器人文件都能跑。
 * 時間只在 advance() 裡前進，所以同一個種子結果完全相同。
 */
import type { MainModule, MjData, MjModel } from '@mujoco/mujoco';
import { analyze, type Circuit, type Feed } from './circuit.ts';
import { G, compile, driveRatio, gearRatio, TIMESTEP, type Compiled } from './compile.ts';
import { boundsOf, fuelOf, placeAll, resolveAll, rootOf, subtree, type Doc, type Resolved, type ResolvedMap } from './doc.ts';
import { CURVES, type EngineCurve } from './engine.ts';
import { ALPHA_CU, Heat } from './thermal.ts';
import { busTalk, freshRegs, get16, put16, REG, signed, unsigned, type BusServo } from './feetech.ts';
import { axisAngle, mul, rotate, type Vec3 } from './math.ts';
import { makeRng, type Rng } from './param.ts';
import { step as stepperStep, stepperFromSpec, stepperInit, type StepperParams, type StepperState } from './models/stepper.ts';
import { bldcFromSpec, bldcInit, step as bldcStep, throttle, type BldcParams, type BldcState } from './models/bldc.ts';

const STEP_US = TIMESTEP * 1e6, DEG = 180 / Math.PI, RPM = 30 / Math.PI;
const AIR = 1.225;
// LSM6DSO 表 44、48：ODR 欄位 → Hz；表 45、47：量程欄位 → 每 LSB
const ODR = [0, 12.5, 26, 52, 104, 208, 416, 833, 1666, 3332, 6664];
const ACCEL_LSB = [0.061e-3, 0.488e-3, 0.122e-3, 0.244e-3], GYRO_LSB = [8.75e-3, 17.5e-3, 35e-3, 70e-3];
const OBJ = { body: 1, joint: 3, tendon: 18 }, CON = { equality: 0, tendon: 2 };
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const hex = (a: number[]) => a.map((x) => x.toString(16).padStart(2, '0')).join('');

/** 起始就重疊的剛體對：不算碰撞，否則一開始會被彈開。回傳名稱對 */
export function startOverlaps(mj: MainModule, doc: Doc): [string, string][] {
  const R = resolveAll(doc), c = compile(doc, R), m = mj.MjModel.from_xml_string(c.xml);
  if (!m) throw new Error('機器人模型無法建立');
  const d = new mj.MjData(m), out = new Map<string, [string, string]>();
  try {
    for (const [id, q] of Object.entries(doc.pose)) { const j = mj.mj_name2id(m, OBJ.joint, `j_${id}`); if (j >= 0 && R.get(id)?.joint?.type !== 'ball') d.qpos[m.jnt_qposadr[j]] = q; }
    mj.mj_forward(m, d);
    const names = new Map(c.bodies.map((b) => [mj.mj_name2id(m, OBJ.body, b.name), b.name]));
    const list = d.contact;
    for (let i = 0; i < d.ncon; i++) {
      const k = list.get(i)!, a = names.get(m.geom_bodyid[k.geom1]), b = names.get(m.geom_bodyid[k.geom2]);
      if (a && b && k.dist < -1e-5) { const p = [a, b].sort() as [string, string]; out.set(p.join(' '), p); }
      k.delete();
    }
    list.delete();
  } finally { d.delete(); m.delete(); }
  return [...out.values()];
}

export interface Plan { doc: Doc; circuit: Circuit; ready: boolean; exclude: [string, string][] }
/** 每份設計算一次就好的東西 */
export function plan(mj: MainModule, doc: Doc): Plan {
  const a = analyze(doc, resolveAll(doc));
  return { doc, circuit: a.safe ? a.circuit : { controller: null, feeds: {}, imus: {}, drivers: {}, motors: {}, encoders: {}, io: {}, buses: [], steppers: {}, bldcs: {}, levels: {} }, ready: a.ready, exclude: startOverlaps(mj, doc) };
}

// ── 供電
class Cell {
  v: number; draw = 0; amps = 0; charge = 0; peak = 0;
  constructor(readonly r: Resolved, readonly heat: Heat) { this.v = r.s.voltage; }
  settle() {
    this.amps = this.draw; this.heat.step(this.draw * this.draw * this.r.s.resistance, TIMESTEP); this.peak = Math.max(this.peak, this.draw); this.charge += this.draw * TIMESTEP;
    this.v = Math.max(0, this.r.s.voltage - this.draw * this.r.s.resistance);
    this.draw = 0;
  }
}
class Reg {
  v: number; draw = 0; amps = 0; peak = 0;
  constructor(readonly r: Resolved, readonly cells: Cell[]) { this.v = r.s.out; }
  settle() {
    const vin = this.cells.reduce((s, c) => s + c.v, 0), { out, maxCurrent, minIn, efficiency } = this.r.s;
    this.amps = this.draw; this.peak = Math.max(this.peak, this.draw);
    for (const c of this.cells) c.draw += vin > 0.5 ? (this.v * this.draw) / (efficiency * vin) : 0;
    // 超過電流上限就降壓
    const target = Math.min(out, Math.max(0, vin - (minIn - out))) * (this.draw > maxCurrent ? maxCurrent / this.draw : 1);
    this.v += 0.2 * (target - this.v);
    this.draw = 0;
  }
}
class Rail {
  constructor(readonly cells: Cell[], readonly reg: Reg | null) {}
  get v() { if (this.reg) return this.reg.v; let s = 0; for (const c of this.cells) s += c.v; return s; }
  take(i: number) { if (this.reg) this.reg.draw += i; else for (const c of this.cells) c.draw += i; }
}

/** 輸出軸側的直流減速馬達（忽略電感）；摩擦由關節處理 */
export function motorConstants(s: Record<string, number>) {
  const resistance = s.volts / s.stallCurrent;
  return { resistance, ke: (s.volts - s.noLoadCurrent * resistance) / s.noLoadSpeed, kt: s.torquePerAmp };
}
class Joint {
  peak = 0; sum2 = 0; torque = 0;
  constructor(readonly id: string, readonly r: Resolved, readonly q: number, readonly v: number) {}
  apply(sim: Sim, t: number) { this.torque = t; this.peak = Math.max(this.peak, Math.abs(t)); this.sum2 += t * t; sim.force[this.v] += t; }
}
interface Motor { j: Joint; k: ReturnType<typeof motorConstants>; rail: Rail | null; link: Circuit['motors'][string] | null; amps: number; peakAmps: number; sumI2: number; duty: number; ron: number; heat: Heat; board: Heat | null }
interface Servo { j: Joint; k: ReturnType<typeof motorConstants>; rail: Rail; pin: number | null; goal: number | null; ramp: number; rampV: number; amps: number; duty: number; hot: number; weak: boolean; regs: Uint8Array | null; peakAmps: number; heat: Heat; tripped: boolean }
interface Engine { j: Joint; curve: EngineCurve; rail: Rail | null; io: Record<string, number | null>; running: boolean; intake: number; integral: number; net: number; gps: number; tank: Tank | null; turns: number; starting: boolean }
/** 步進馬達：驅動器的 STEP 脈衝 → 命令位置；扭矩、電流、發熱由 models/stepper.ts 算 */
interface Stepper { j: Joint; p: StepperParams; st: StepperState; drv: string; sign: 1 | -1; rail: Rail; heat: Heat; board: Heat; amps: number; peakAmps: number; rate: number }
/** 無刷馬達＋航模電調：油門脈寬 → 占空比（六步換相）；要先送低油門解鎖 */
interface Brushless { j: Joint; p: BldcParams; st: BldcState; esc: string; sign: 1 | -1; rail: Rail; heat: Heat; board: Heat; amps: number; peakAmps: number; armed: boolean; low: number; cmd: number }
interface Tank { id: string; kg: number; start: number; body: number }
interface Gearbox { id: string; r: Resolved; rail: Rail | null; io: Record<string, number | null>; engine: Engine; tendon: number; adr: number; outs: { j: Joint; sign: number; order: number }[]; final: number; eff: number; gear: number; want: number; wait: number; clutch: number; load: number }
interface Brake { j: Joint; rail: Rail | null; pin: number | null; pos: number }
interface Imu { sda: number; scl: number; regs: Uint8Array; nextG: number; nextA: number; gyroBias: number[]; accelBias: number[]; adr: number; r: Resolved }

export interface Channel { key: string; label: string; unit: string; group: string }
export interface PartStat { id: string; peakTorque: number; rmsTorque: number; peakCurrent: number; rmsCurrent: number }
/** 溫度：這次的最高溫，以及一直重複這次動作的穩態溫度與到上限的時間 */
export interface HeatStat { id: string; kind: Heat['kind']; sensor: boolean; peak: number; limit: number; steady: number; power: number; toLimit: number | null }
export class Brownout extends Error {}

export class Sim {
  readonly model: MjModel;
  readonly data: MjData;
  readonly R: ResolvedMap;
  readonly compiled: Compiled;
  /** compiled.bodies 對應的 MuJoCo 剛體編號 */
  readonly bodyIds: number[];
  /** 主體：裝著控制板（或最重）的那一塊；完全固定的機器人為 null */
  readonly main: number | null;
  timeUs = 0;
  failed = false;
  /** 過熱保護動作或零件超溫 */
  readonly notes: { t: number; text: string; damage: boolean }[] = [];
  onNote?: (text: string) => void;
  private readonly heats: Heat[] = [];
  private readonly boards = new Map<string, Heat>();
  private note(h: Heat, text: string, damage: boolean) { if (h.noted) return; h.noted = true; this.notes.push({ t: this.timeUs / 1e6, text, damage }); this.onNote?.(text); }
  force: Float64Array = new Float64Array(0);
  readonly stats = { maxTilt: 0, maxDrift: 0, maxTurn: 0, distance: 0, topSpeed: 0, steps: 0 };
  onStep?: () => void;
  readonly channels: Channel[] = [];
  private readonly reads: (() => number)[] = [];

  private readonly rng: Rng;
  private debtUs = 0;
  private readonly scratch: MjData;
  private readonly cells = new Map<string, Cell>();
  private readonly regs = new Map<string, Reg>();
  private readonly motors: Motor[] = [];
  private readonly servos: Servo[] = [];
  private readonly steppers: Stepper[] = [];
  private readonly brushless: Brushless[] = [];
  private readonly engines: Engine[] = [];
  private readonly boxes: Gearbox[] = [];
  private readonly brakes: Brake[] = [];
  private readonly gears: { eq: number; out: Joint; k: number; loss: number; load: number }[] = [];
  private readonly imus: Imu[] = [];
  private readonly sonars: { r: Resolved; trig: number; echo: number; body: number; local: Vec3; dir: Vec3[]; last: number; fired: number }[] = [];
  private readonly switches: { pin: number; adr: number; force: number }[] = [];
  private readonly buses: { tx: number; rx: number; servos: BusServo[]; inbox: number[]; queue: { at: number; b: number }[]; freeAt: number }[] = [];
  private readonly joints = new Map<string, Joint>();
  private readonly baseFriction: Float64Array;
  private readonly brain: { callTime: number; current: number; rail: Rail } | null;
  private readonly pins = new Map<number, number>();
  private readonly pwm = new Map<number, { duty: number; freq: number }>();
  private pushLeft = 0;
  private pushForce: Vec3 = [0, 0, 0];
  /** 推哪一個剛體（MuJoCo 編號）；null 是整台（主剛體） */
  private pushBody: number | null = null;
  private up0: Vec3 = [0, 0, 1];
  private start: number[] = [0, 0, 0];
  private lastYaw = 0; private turned = 0; private tiltNow = 0;
  private fuelStep = 0;

  constructor(private readonly mj: MainModule, readonly planned: Plan, seed = 1, sampled = false) {
    const { doc, circuit } = planned;
    const draw = sampled ? makeRng(seed) : undefined;
    this.R = resolveAll(doc, draw);
    const R = this.R;
    this.rng = makeRng(seed ^ 0x9e3779b9);
    const sg = doc.env.comSigma;
    this.compiled = compile(doc, R, { exclude: planned.exclude, comShift: draw && sg ? [sg * draw.normal(), sg * draw.normal(), sg * draw.normal()] : undefined });
    const model = mj.MjModel.from_xml_string(this.compiled.xml);
    if (!model) throw new Error('機器人模型無法建立');
    this.model = model;
    this.data = new mj.MjData(model);
    this.scratch = new mj.MjData(model);
    this.bodyIds = this.compiled.bodies.map((b) => mj.mj_name2id(model, OBJ.body, b.name));
    this.baseFriction = Float64Array.from(model.dof_frictionloss as Float64Array);

    const roots = doc.parts.filter((p) => !p.parent && !p.fixed), esp = doc.parts.find((p) => p.type === 'esp32');
    const heavy = (id: string) => subtree(doc, id).reduce((s, x) => s + R.get(x)!.mass, 0);
    const brainRoot = esp ? rootOf(doc, esp.id) : null;
    const main = brainRoot ? (brainRoot.fixed ? null : brainRoot) : roots.sort((a, b) => heavy(b.id) - heavy(a.id))[0] ?? null;
    this.main = main ? mj.mj_name2id(model, OBJ.body, `r_${main.id}`) : null;

    for (const [id, r] of R) if (r.joint) { const j = mj.mj_name2id(model, OBJ.joint, `j_${id}`); this.joints.set(id, new Joint(id, r, model.jnt_qposadr[j], model.jnt_dofadr[j])); }
    const qpos = this.data.qpos as Float64Array;
    for (const [id, q] of Object.entries(doc.pose)) { const j = this.joints.get(id); if (j && j.r.joint!.type !== 'ball') qpos[j.q] = q; }
    if (main && doc.trial.tilt) {
      // 整台往前傾，最低點維持原來的高度
      const P = placeAll(doc, R), ids = subtree(doc, main.id), low = boundsOf(doc, R, P, ids).min[2], turn = { pos: [0, 0, 0] as Vec3, rot: axisAngle([0, 1, 0], doc.trial.tilt) };
      const b = mul(turn, main), Q = placeAll({ ...doc, parts: doc.parts.map((p) => (p === main ? { ...p, pos: b.pos, rot: b.rot } : p)) }, R), dz = low - boundsOf(doc, R, Q, ids).min[2];
      const a = model.jnt_qposadr[model.body_jntadr[this.main!]];
      qpos.set([b.pos[0], b.pos[1], b.pos[2] + dz, ...b.rot], a);
    }
    mj.mj_forward(model, this.data);

    // ── 供電
    const ambient = doc.env.ambient;
    const rail = (f: Feed | undefined) => {
      if (!f) return null;
      const cells = f.batteries.map((id) => { if (!this.cells.has(id)) this.cells.set(id, new Cell(R.get(id)!, this.heated(Heat.of(id, 'cell', R.get(id)!.s, ambient)))); return this.cells.get(id)!; });
      if (f.regulator && !this.regs.has(f.regulator)) this.regs.set(f.regulator, new Reg(R.get(f.regulator)!, cells));
      return new Rail(cells, f.regulator ? this.regs.get(f.regulator)! : null);
    };
    const b = circuit.controller ? R.get(circuit.controller)! : null;
    this.brain = b ? { callTime: b.s.callTime, current: b.s.current, rail: rail(circuit.feeds[b.part.id])! } : null;

    // ── 零件
    const sensorAdr = (kind: string, part: string) => model.sensor_adr[this.compiled.sensors.findIndex((s) => s.kind === kind && s.part === part)] as number;
    const tanks = new Map<string, Tank>();
    const tankOf = (id: string) => { if (!tanks.has(id)) { const kg = fuelOf(R.get(id)!); tanks.set(id, { id, kg, start: kg, body: mj.mj_name2id(model, OBJ.body, `f_${id}`) }); } return tanks.get(id)!; };
    for (const [id, r] of R) {
      const j = this.joints.get(id)!, io = circuit.io[id] ?? {}, feed = rail(circuit.feeds[id]);
      switch (r.type.device) {
        case 'dcmotor': {
          const link = circuit.motors[id] ?? null, d = link ? R.get(link.driver)! : null;
          const board = link && d ? this.boards.get(link.driver) ?? this.boards.set(link.driver, this.heated(Heat.of(link.driver, 'board', d.s, ambient))).get(link.driver)! : null;
          this.motors.push({ j, k: motorConstants(r.s), rail: link ? rail(circuit.drivers[link.driver] ? circuit.feeds[link.driver] : undefined) : null, link, amps: 0, peakAmps: 0, sumI2: 0, duty: 0, ron: d?.s.resistance ?? 0, heat: this.heated(Heat.of(id, 'winding', r.s, ambient)), board });
          break;
        }
        case 'pwmServo': case 'busServo':
          if (feed) this.servos.push({ j, k: motorConstants(r.s), rail: feed, pin: io.SIG ?? null, goal: null, ramp: 0, rampV: 0, amps: 0, duty: 0, hot: 0, weak: false, regs: r.type.device === 'busServo' ? freshRegs(r.d.id) : null, peakAmps: 0, heat: this.heated(Heat.of(id, 'winding', r.s, ambient, r.type.device === 'busServo')), tripped: false });
          break;
        case 'engine': {
          const l = doc.links.find((x) => x.kind === 'fuel' && x.engine === id), from = r.d.fuel !== undefined ? id : l?.kind === 'fuel' ? l.tank : null;
          this.engines.push({ j, curve: CURVES[r.part.type], rail: feed, io, running: false, intake: 0, integral: 0, net: 0, gps: 0, tank: from ? tankOf(from) : null, turns: 0, starting: false });
          break;
        }
        case 'stepper': {
          const link = circuit.steppers[id], d = link ? R.get(link.driver)! : null, r2 = link ? rail(circuit.feeds[link.driver]) : null;
          if (!link || !d || !r2) break;
          const board = this.boards.get(link.driver) ?? this.boards.set(link.driver, this.heated(Heat.of(link.driver, 'board', d.s, ambient))).get(link.driver)!;
          // 黏滯阻尼已經在關節上，模型不重複算
          const p = { ...stepperFromSpec(r.s, d.s, { Vs: r2.v, I: d.d.amps, microsteps: d.d.micro }), B: 0 };
          this.steppers.push({ j, p, st: stepperInit(qpos[j.q]), drv: link.driver, sign: link.sign, rail: r2, heat: this.heated(Heat.of(id, 'winding', r.s, ambient)), board, amps: 0, peakAmps: 0, rate: 0 });
          break;
        }
        case 'bldc': {
          const link = circuit.bldcs[id], e = link ? R.get(link.esc)! : null, r2 = link ? rail(circuit.feeds[link.esc]) : null;
          if (!link || !e || !r2) break;
          const board = this.boards.get(link.esc) ?? this.boards.set(link.esc, this.heated(Heat.of(link.esc, 'board', e.s, ambient))).get(link.esc)!;
          this.brushless.push({ j, p: bldcFromSpec(r.s, e.s, 'sixstep'), st: bldcInit(), esc: link.esc, sign: link.sign, rail: r2, heat: this.heated(Heat.of(id, 'winding', r.s, ambient)), board, amps: 0, peakAmps: 0, armed: false, low: 0, cmd: 0 });
          break;
        }
        case 'brake': this.brakes.push({ j, rail: feed, pin: io.BRK ?? null, pos: 0 }); break;
        case 'imu': {
          const w = circuit.imus[id];
          if (!w) break;
          const n = () => this.rng.normal(), regs = new Uint8Array(128);
          regs[0x0f] = 0x6c; regs[0x12] = 0x04; // WHO_AM_I；CTRL3_C 的 IF_INC 預設開
          // y 軸常用來平衡，用抽樣值；其他軸給同量級的偏移
          this.imus.push({ ...w, regs, nextA: 0, nextG: 0, gyroBias: [n() * r.s.gyroBias, r.s.gyroBias, n() * r.s.gyroBias], accelBias: [r.s.accelBias, n() * r.s.accelBias, n() * r.s.accelBias], adr: sensorAdr('gyro', id), r });
          break;
        }
        case 'sonar': {
          if (io.TRIG == null || io.ECHO == null) break;
          const w = this.compiled.where.get(id)!, half = (r.s.angle / 2) * 0.9, at = mul(w.pose, { pos: [0, 0, 0.015], rot: [1, 0, 0, 0] });
          const dir = [[0, 0, 1] as Vec3, ...Array.from({ length: 6 }, (_, i): Vec3 => [Math.sin(half) * Math.cos((i * Math.PI) / 3), Math.sin(half) * Math.sin((i * Math.PI) / 3), Math.cos(half)])].map((d) => rotate(at.rot, d));
          this.sonars.push({ r, trig: io.TRIG, echo: io.ECHO, body: mj.mj_name2id(model, OBJ.body, w.body), local: at.pos, dir, last: 0, fired: -1 });
          break;
        }
        case 'switch': if (io.NO != null) this.switches.push({ pin: io.NO, adr: sensorAdr('touch', id), force: r.s.force }); break;
      }
    }
    let eq = 0;
    for (const l of doc.links) {
      if (l.kind === 'gear') { const g = gearRatio(doc, R, l); if (g) this.gears.push({ eq: eq++, out: this.joints.get(g.b)!, k: g.k, loss: 1 - g.efficiency, load: 0 }); }
      if (l.kind === 'pin') eq++;
      if (l.kind !== 'drive') continue;
      const g = driveRatio(doc, R, l), engine = this.engines.find((e) => e.j.id === l.engine), r = R.get(l.gearbox);
      if (!g || !engine || !r) continue;
      const tendon = mj.mj_name2id(model, OBJ.tendon, `t_${l.id}`), adr = model.tendon_adr[tendon];
      this.boxes.push({ id: l.gearbox, r, rail: rail(circuit.feeds[l.gearbox]), io: circuit.io[l.gearbox] ?? {}, engine, tendon, adr, outs: g.outputs.map((o, i) => ({ j: this.joints.get(o.joint)!, sign: o.sign, order: i + 1 })), final: g.final, eff: r.s.efficiency * (l.diff ? R.get(l.diff)!.s.efficiency : 1), gear: 0, want: 0, wait: 0, clutch: 0, load: 0 });
    }
    for (const x of circuit.buses) {
      const servos = x.servos.map((id): BusServo => {
        const s = this.servos.find((v) => v.j.id === id)!, r = s.regs!;
        return {
          id: r[REG.ID], regs: r,
          refresh: () => {
            const q = this.data.qpos[s.j.q], w = this.data.qvel[s.j.v];
            put16(r, REG.POS, signed(Math.round(2048 + (q * 4096) / (2 * Math.PI)))); put16(r, REG.VEL, signed(Math.round((w * 4096) / (2 * Math.PI)))); put16(r, REG.LOAD, signed(Math.round(s.duty * 1000), 10));
            r[REG.VOLT] = Math.round(s.rail.v * 10); r[REG.TEMP] = clamp(Math.round(s.heat.th), 0, 255); r[REG.STATUS] = (s.weak ? 32 : 0) | (s.tripped ? 4 : 0); r[REG.MOVING] = Math.abs(w) > 0.02 ? 1 : 0; put16(r, REG.CURRENT, signed(Math.round(s.amps / 0.0065)));
          },
          written: (a, n) => {
            const hit = (x: number, w = 2) => a < x + w && a + n > x;
            if (hit(REG.GOAL)) { r[REG.TORQUE_ON] = 1; s.weak = false; s.hot = 0; if (s.goal === null) { s.ramp = this.data.qpos[s.j.q]; s.rampV = 0; } s.goal = ((unsigned(get16(r, REG.GOAL)) - 2048) * 2 * Math.PI) / 4096; }
            if (s.tripped) r[REG.TORQUE_ON] = 0;
            if (hit(REG.TORQUE_ON, 1)) { if (!r[REG.TORQUE_ON]) s.goal = null; else if (r[REG.TORQUE_ON] === 1 && s.goal === null) { s.goal = s.ramp = this.data.qpos[s.j.q]; s.rampV = 0; } }
          },
        };
      });
      this.buses.push({ tx: x.tx, rx: x.rx, servos, inbox: [], queue: [], freeAt: 0 });
    }
    const r0 = this.main !== null ? (this.data.xmat as Float64Array).slice(this.main * 9, this.main * 9 + 9) : null;
    if (r0) {
      // 傾斜以設計姿勢為準，不以起始微傾為準
      const P = main!.rot, inverse = [P[0], -P[1], -P[2], -P[3]] as const;
      this.up0 = rotate(inverse, [0, 0, 1]); this.fwd0 = rotate(inverse, [1, 0, 0]);
      this.start = [...this.mainPos()]; this.lastYaw = this.yaw();
    }
    this.defineChannels();
  }
  private fwd0: Vec3 = [1, 0, 0];
  private heated(h: Heat) { this.heats.push(h); return h; }

  dispose() { this.scratch.delete(); this.data.delete(); this.model.delete(); }

  // ── 時間
  advance(us: number) { this.debtUs += us; while (this.debtUs >= STEP_US) { this.debtUs -= STEP_US; this.step(); this.onStep?.(); } }
  nowUs() { return this.timeUs + this.debtUs; }
  /** dir 是水平角，0 為往前（度） */
  /** dir 是水平方向（度）；up 為 1 往上、-1 往下（這時不看 dir）。body 是要推的剛體，不給就推整台 */
  push(force: number, dir = 0, seconds = 0.1, body: number | null = null, up = 0) {
    this.pushForce = up ? [0, 0, force * Math.sign(up)] : [force * Math.cos(dir / DEG), force * Math.sin(dir / DEG), 0];
    this.pushLeft = seconds; this.pushBody = body;
  }

  // ── 主體姿態
  mainPos(): ArrayLike<number> & Iterable<number> { const i = this.main!; return (this.data.xipos as Float64Array).slice(i * 3, i * 3 + 3); }
  private axis(v: Vec3): Vec3 { const i = this.main! * 9, m = this.data.xmat as Float64Array; return [m[i] * v[0] + m[i + 1] * v[1] + m[i + 2] * v[2], m[i + 3] * v[0] + m[i + 4] * v[1] + m[i + 5] * v[2], m[i + 6] * v[0] + m[i + 7] * v[1] + m[i + 8] * v[2]]; }
  /** 與直立的夾角（rad） */
  tilt() { return this.main === null ? 0 : Math.acos(clamp(this.axis(this.up0)[2], -1, 1)); }
  /** 前傾角，往前為正，與偏航無關 */
  pitch() { if (this.main === null) return 0; const f = this.axis(this.fwd0), u = this.axis(this.up0)[2]; return Math.atan2(-f[2], (Math.sign(u) || 1) * Math.hypot(f[0], f[1])); }
  yaw() { if (this.main === null) return 0; const f = this.axis(this.fwd0); return Math.atan2(f[1], f[0]); }
  speed() { if (this.main === null) return 0; const a = this.model.jnt_dofadr[this.model.body_jntadr[this.main]], v = this.data.qvel as Float64Array, f = this.axis(this.fwd0), h = Math.hypot(f[0], f[1]) || 1; return (v[a] * f[0] + v[a + 1] * f[1]) / h; }
  jointAngle(id: string) { return this.data.qpos[this.joints.get(id)!.q] as number; }
  jointSpeed(id: string) { return this.data.qvel[this.joints.get(id)!.v] as number; }

  // ── 訊號
  private level(io: number | null | undefined) { if (io == null) return 0; const p = this.pwm.get(io); return p ? (p.duty > 0.5 ? 1 : 0) : this.pins.get(io) ?? 0; }
  /** 控制脈寬 µs；沒有合理脈衝回 null */
  private pulse(io: number | null | undefined) { if (io == null) return null; const p = this.pwm.get(io); if (!p || p.freq < 30 || p.freq > 400) return null; const us = (p.duty * 1e6) / p.freq; return us > 400 && us < 2700 ? us : null; }

  private step() {
    const { data, model, mj } = this;
    const qvel = data.qvel as Float64Array, qpos = data.qpos as Float64Array;
    this.force = data.qfrc_applied as Float64Array;
    this.force.fill(0);
    const loss = model.dof_frictionloss as Float64Array;
    loss.set(this.baseFriction);
    if (this.brain) for (const c of this.brain.rail.cells) c.draw += this.brain.current;

    for (const m of this.motors) {
      const w = qvel[m.j.v];
      if (!m.link || !m.rail) { m.amps = 0; m.heat.power = 0; m.duty = 0; m.j.apply(this, 0); continue; }
      const d = this.planned.circuit.drivers[m.link.driver], a = this.level(d.ina), b = this.level(d.inb);
      m.duty = (a === b ? 0 : a ? 1 : -1) * (d.pwm === null ? 0 : this.pwm.get(d.pwm)?.duty ?? this.pins.get(d.pwm) ?? 0) * m.link.sign;
      // 驅動板過熱保護時輸出關閉，馬達兩端浮接
      if (m.board?.tripped) m.duty = 0;
      const hot = m.k.resistance * (1 + ALPHA_CU * (m.heat.tw - 25));
      m.amps = m.board?.tripped ? 0 : (m.duty * m.rail.v - m.k.ke * w) / (hot + m.ron);
      if (m.board) this.boardLoss.set(m.board, (this.boardLoss.get(m.board) ?? 0) + m.amps * m.amps * m.ron);
      m.heat.power = m.amps * m.amps * hot;
      m.j.apply(this, m.k.kt * m.amps);
      m.rail.take(Math.max(0, m.duty * m.amps)); // 保守估計：煞車回充的電不計入
      m.peakAmps = Math.max(m.peakAmps, Math.abs(m.amps)); m.sumI2 += m.amps * m.amps;
    }
    for (const s of this.servos) this.stepServo(s, qpos[s.j.q], qvel[s.j.v]);
    for (const m of this.steppers) {
      const io = this.planned.circuit.io[m.drv] ?? {}, p = io.STEP == null ? undefined : this.pwm.get(io.STEP);
      // STEP 用 PWM 送：每個週期一個上升沿；DIR 高＝正轉
      m.rate = p && p.duty > 0.02 && p.duty < 0.98 ? p.freq : 0;
      // RST、SLP 要高、EN 要低才會動；沒接 ESP32 的看固定電位（浮接當作不會動）
      const lv = this.planned.circuit.levels[m.drv] ?? {}, at = (n: string) => (io[n] != null ? this.level(io[n]) : lv[n]);
      const dir = this.level(io.DIR) ? 1 : -1, enable = !m.board.tripped && ['RST', 'SLP'].every((n) => !(n in io) && !(n in lv) ? true : at(n) === 1) && (!('EN' in io) && !('EN' in lv) ? true : at('EN') === 0);
      const out = stepperStep(m.p, m.st, { pulses: m.rate * TIMESTEP * dir * m.sign, enable, theta: qpos[m.j.q], omega: qvel[m.j.v], vs: m.rail.v, tw: m.heat.tw }, TIMESTEP);
      m.st = out.state; m.amps = out.current; m.peakAmps = Math.max(m.peakAmps, Math.abs(out.current));
      m.j.apply(this, out.torque); m.rail.take(Math.max(0, out.current));
      m.heat.power = out.heat; this.boardLoss.set(m.board, (this.boardLoss.get(m.board) ?? 0) + out.heatDriver);
    }
    for (const m of this.brushless) {
      const us = this.pulse(this.planned.circuit.io[m.esc]?.SIG);
      // BLHeli 解鎖：開機後要先收到約 0.3 秒的低油門；沒有訊號就停（失控保護）
      if (!m.armed) { m.low = us !== null && us <= 1050 ? m.low + TIMESTEP : 0; if (m.low >= 0.3) m.armed = true; }
      m.cmd = m.armed && us !== null && !m.board.tripped ? throttle(us, m.p.reversible) : 0;
      // 相線換兩條：電調照樣「正轉」，馬達軸實際反方向轉，所以轉速與扭矩都乘上 sign
      const out = bldcStep(m.p, m.st, { cmd: m.cmd, vdc: m.rail.v, omega: qvel[m.j.v] * m.sign, tw: m.heat.tw }, TIMESTEP);
      m.st = out.state; m.amps = out.current; m.peakAmps = Math.max(m.peakAmps, Math.abs(out.current));
      m.j.apply(this, out.torque * m.sign); m.rail.take(Math.max(0, out.current));
      m.heat.power = out.heat; this.boardLoss.set(m.board, (this.boardLoss.get(m.board) ?? 0) + out.heatEsc);
    }
    this.stepHeat();
    for (const b of this.brakes) {
      const us = b.rail ? this.pulse(b.pin) : null, want = us === null ? 0 : clamp((us - 1000) / 1000, 0, 1), d = TIMESTEP / b.j.r.s.brakeTime;
      b.pos += clamp(want - b.pos, -d, d);
      loss[b.j.v] += b.pos * b.j.r.s.brake;
    }
    for (const e of this.engines) this.stepEngine(e, qvel[e.j.v], loss);
    for (const g of this.boxes) this.stepBox(g, qvel, loss);
    for (const g of this.gears) loss[g.out.v] += g.loss * g.load;
    for (const r of this.regs.values()) r.settle();
    for (const c of this.cells.values()) c.settle();

    const ext = data.xfrc_applied as Float64Array;
    // 推一下：力加在那個剛體的重心上，推完歸零
    const target = this.pushBody ?? this.main;
    if (target !== null && target !== this.main) { const i = target * 6, on = this.pushLeft > 0; for (let a = 0; a < 3; a++) ext[i + a] = on ? this.pushForce[a] : 0; }
    if (this.main !== null) {
      const i = this.main * 6, on = this.pushLeft > 0 && target === this.main, k = this.planned.doc.env.cda;
      for (let a = 0; a < 3; a++) ext[i + a] = on ? this.pushForce[a] : 0;
      if (k) { const d = model.jnt_dofadr[model.body_jntadr[this.main]], v = [qvel[d], qvel[d + 1], qvel[d + 2]], s = Math.hypot(v[0], v[1], v[2]); for (let a = 0; a < 3; a++) ext[i + a] -= 0.5 * AIR * k * s * v[a]; }
    }
    if (this.pushLeft > 0) this.pushLeft -= TIMESTEP;
    mj.mj_step(model, data);
    this.timeUs += STEP_US;
    this.stats.steps++;
    if (!Number.isFinite(data.qpos[0] ?? 0)) throw new Error('物理計算發散，請檢查尺寸與重量');
    if (this.boxes.length || this.gears.length) this.readLoads();
    for (const i of this.imus) this.sampleImu(i);
    this.burnFuel();
    if (this.brain && this.brain.rail.v < 3.9) throw new Brownout('供電掉到 3.9 V 以下，ESP32 會重新開機');

    if (this.main === null) return;
    const st = this.stats, p = this.main * 3, x = data.xipos as Float64Array, t = (this.tiltNow = this.tilt()), lim = this.planned.doc.trial;
    st.maxTilt = Math.max(st.maxTilt, t);
    st.maxDrift = Math.max(st.maxDrift, Math.hypot(x[p] - this.start[0], x[p + 1] - this.start[1]));
    const v = Math.abs(this.speed()); st.topSpeed = Math.max(st.topSpeed, v); st.distance += v * TIMESTEP;
    if (t < 1.2) { const y = this.yaw(); this.turned += Math.atan2(Math.sin(y - this.lastYaw), Math.cos(y - this.lastYaw)); this.lastYaw = y; }
    if (!this.failed) st.maxTurn = Math.max(st.maxTurn, Math.abs(this.turned));
    if (lim.maxTilt > 0 && t * DEG > lim.maxTilt) this.failed = true;
  }

  private readonly boardLoss = new Map<Heat, number>();
  private stepHeat() {
    const name = (id: string) => this.R.get(id)!.part.name, deg = (h: Heat) => Math.round(h.watched);
    for (const m of [...this.motors, ...this.steppers, ...this.brushless]) {
      m.heat.step(m.heat.power, TIMESTEP);
      if (m.heat.tw > m.heat.limit) this.note(m.heat, `${name(m.j.id)}繞組到 ${deg(m.heat)} °C，超過 ${m.heat.limit} °C，會燒壞`, true);
    }
    for (const [h, p] of this.boardLoss) {
      h.step(p, TIMESTEP);
      if (!h.tripped && h.th > h.limit) { h.tripped = true; this.note(h, `${name(h.id)}到 ${deg(h)} °C，過熱保護關閉輸出`, false); }
      else if (h.tripped && h.th < (this.R.get(h.id)!.s.treset ?? h.limit - 20)) h.tripped = false; // 沒有復歸溫度資料的板子：降 20 °C 才恢復（假設）
    }
    this.boardLoss.clear();
    for (const s of this.servos) {
      s.heat.step(s.heat.power, TIMESTEP);
      const limit = s.regs ? s.regs[13] || s.heat.limit : s.heat.limit;
      if (s.heat.watched > limit) {
        if (s.regs) { if (!s.tripped) { s.tripped = true; s.goal = null; s.regs[REG.TORQUE_ON] = 0; this.note(s.heat, `${name(s.j.id)}內部到 ${deg(s.heat)} °C，過熱保護關掉扭力`, false); } }
        else this.note(s.heat, `${name(s.j.id)}繞組到 ${deg(s.heat)} °C，超過 ${limit} °C，會燒壞`, true);
      } else if (s.tripped && s.heat.watched < limit - 5) s.tripped = false;
    }
    for (const c of this.cells.values()) if (c.heat.th > c.heat.limit) this.note(c.heat, `${name(c.r.part.id)}到 ${deg(c.heat)} °C，超過放電上限 ${c.heat.limit} °C`, true);
  }
  heatStats(): HeatStat[] { return this.heats.map((h) => { const s = h.steady(); return { id: h.id, kind: h.kind, sensor: h.sensor, peak: h.peak, limit: h.limit, steady: s.temp, power: s.power, toLimit: s.toLimit }; }); }

  private stepServo(s: Servo, q: number, w: number) {
    const p = s.j.r.s;
    let goal = s.tripped ? null : s.goal, cap = 1;
    if (s.regs) {
      if (goal !== null) {
        // 目標沿著設定的速度與加速度走，0 代表不限制
        const r = s.regs, top = unsigned(get16(r, REG.SPEED)) * ((2 * Math.PI) / 4096), acc = (r[REG.ACC] * 8.7) / DEG, d = goal - s.ramp;
        if (top <= 0 && acc <= 0) s.ramp = goal;
        else {
          const want = Math.sign(d) * Math.min(top > 0 ? top : Infinity, acc > 0 ? Math.sqrt(2 * acc * Math.abs(d)) : Infinity, Math.abs(d) / TIMESTEP);
          s.rampV = acc > 0 ? s.rampV + clamp(want - s.rampV, -acc * TIMESTEP * 1.2, acc * TIMESTEP) : want;
          s.ramp = Math.abs(d) < 1e-5 ? goal : s.ramp + s.rampV * TIMESTEP;
        }
        goal = s.ramp;
      }
      cap = Math.min(1, get16(s.regs, REG.LIMIT) / 1000) * (s.weak ? 0.2 : 1);
    } else { const us = this.pulse(s.pin); goal = us === null ? null : (us - 1500) / p.usPerRad; s.goal = goal; }
    if (goal === null) { s.amps = 0; s.duty = 0; s.heat.power = 0; s.j.apply(this, 0); s.rail.take(p.idle ?? 0); return; }
    s.duty = clamp(((goal - q) / p.full) * (s.regs ? s.regs[REG.P] / 32 : 1), -cap, cap);
    const hot = s.k.resistance * (1 + ALPHA_CU * (s.heat.tw - 25));
    s.amps = (s.duty * s.rail.v - s.k.ke * w) / hot;
    s.heat.power = s.amps * s.amps * hot;
    s.j.apply(this, s.k.kt * s.amps);
    s.rail.take((p.idle ?? 0) + Math.max(0, s.duty * s.amps));
    s.peakAmps = Math.max(s.peakAmps, Math.abs(s.amps));
    // 出力超過 80% 持續 2 秒就降到 20%，直到下一個指令（STS 預設保護）
    if (s.regs) { s.hot = Math.abs(s.duty) > 0.8 ? s.hot + TIMESTEP : 0; if (s.hot > 2) s.weak = true; }
  }

  private stepEngine(e: Engine, w: number, loss: Float64Array) {
    const p = e.j.r.s, on = e.rail !== null && e.rail.v > 8 && this.level(e.io.IGN) === 1 && !!e.tank && e.tank.kg > 0;
    const us = this.pulse(e.io.THR), pedal = us === null ? 0 : clamp((us - 1000) / 1000, 0, 1);
    const drag = e.curve.drag(Math.abs(w)) * p.dragScale, full = Math.max(0, e.curve.full(w) * p.torqueScale);
    loss[e.j.v] += drag;
    let torque = 0;
    e.starting = e.rail !== null && this.level(e.io.START) === 1;
    if (e.starting) {
      const k = clamp(1 - w / p.starterSpeed, 0, 1), v = e.rail!.v / 12;
      // 轉速超過起動馬達就脫離
      torque += p.starterTorque * Math.max(0, v - w / p.starterSpeed) * (w < p.starterSpeed ? 1 : 0);
      e.rail!.take(w < p.starterSpeed ? p.starterCurrent * Math.max(k * 0.2, v - w / p.starterSpeed) : 0);
    }
    e.running = on && w > (e.starting ? p.crankSpeed : p.stall);
    if (e.running) {
      // 怠速控制只在轉速低時補油門
      const err = (p.idle - w) / p.idle;
      const base = full > 0 ? drag / (full + drag) : 0;
      e.integral = clamp(e.integral + err * 1.5 * TIMESTEP, -0.1, 0.5);
      const idle = clamp(base + e.integral + 1.2 * err, 0, 1), cmd = Math.max(pedal, idle);
      e.intake += ((cmd - e.intake) * TIMESTEP) / p.lag;
    } else { e.intake = 0; e.integral = 0; }
    const gas = e.running ? e.intake * (full + (full > 0 ? drag : 0)) : 0;
    e.net = gas - (w > 0.1 ? drag : 0);
    e.gps = e.running ? Math.max(0, e.curve.fuel(w, e.net)) : 0;
    if (e.gps && e.tank) e.tank.kg = Math.max(0, e.tank.kg - (e.gps / 1000) * TIMESTEP);
    e.turns += Math.max(0, w) * TIMESTEP;
    e.j.apply(this, torque + gas);
  }

  private stepBox(g: Gearbox, qvel: Float64Array, loss: Float64Array) {
    const s = g.r.s, auto = s.auto > 0, ratio = (n: number) => (n < 0 ? -s.rev : n > 0 ? s[`r${n}`] : 0);
    const sel = g.rail ? this.pulse(g.io.SEL) : null;
    if (sel !== null) { const n = clamp(Math.round((sel - 1100) / 100), -1, 6); g.want = ratio(n) ? n : 0; } else if (auto && g.io.SEL == null) g.want = 1;
    if (g.want !== g.gear && g.wait <= 0) { g.gear = 0; g.wait = s.shiftTime; }
    if (g.wait > 0 && (g.wait -= TIMESTEP) <= 0) { g.gear = g.want; this.setRatio(g, ratio(g.gear) * g.final); }
    const w = qvel[g.engine.j.v];
    if (auto) g.clutch = clamp((w * w - s.auto * s.auto) / (1.25 * s.auto * s.auto), 0, 1);
    else { const us = g.rail ? this.pulse(g.io.CLT) : null, d = TIMESTEP / s.clutchTime; g.clutch += clamp((us === null ? 0 : clamp((us - 1000) / 1000, 0, 1)) - g.clutch, -d, d); }
    (this.model.tendon_frictionloss as Float64Array)[g.tendon] = g.gear ? g.clutch * s.capacity : 0;
    const G = Math.abs(ratio(g.gear) * g.final);
    if (g.gear) for (const o of g.outs) loss[o.j.v] += ((1 - g.eff) * g.load * G) / g.outs.length;
  }
  private setRatio(g: Gearbox, G: number) {
    if (!G) return;
    const prm = this.model.wrap_prm as Float64Array;
    for (const o of g.outs) prm[g.adr + o.order] = (-o.sign * G) / g.outs.length;
    this.mj.mj_setConst(this.model, this.scratch);
  }
  /** 離合器與齒輪實際傳遞的扭力，用來算效率損失 */
  private readLoads() {
    const d = this.data, n = d.nefc as number, type = d.efc_type as Int32Array, id = d.efc_id as Int32Array, f = d.efc_force as Float64Array, k = TIMESTEP / 0.02;
    const box = this.boxes.map(() => 0), gear = this.gears.map(() => 0);
    for (let i = 0; i < n; i++) {
      if (type[i] === CON.tendon) this.boxes.forEach((g, j) => { if (g.tendon === id[i]) box[j] = Math.abs(f[i]); });
      else if (type[i] === CON.equality) this.gears.forEach((g, j) => { if (g.eq === id[i]) gear[j] = Math.abs(f[i]); });
    }
    this.boxes.forEach((g, j) => (g.load += (box[j] - g.load) * k));
    this.gears.forEach((g, j) => (g.load += (gear[j] - g.load) * k));
  }
  private burnFuel() {
    if (!this.engines.length || this.timeUs < this.fuelStep) return;
    this.fuelStep = this.timeUs + 1e6;
    let dirty = false;
    for (const e of this.engines) {
      const t = e.tank;
      if (!t || t.body < 0 || !e.gps) continue;
      const m = this.model.body_mass as Float64Array, I = this.model.body_inertia as Float64Array, kg = Math.max(1e-4, t.kg);
      m[t.body] = kg; for (let a = 0; a < 3; a++) I[t.body * 3 + a] = kg * 0.005;
      dirty = true;
    }
    if (dirty) this.mj.mj_setConst(this.model, this.scratch);
  }

  // ── 感測器
  private sampleImu(m: Imu) {
    const { regs, r: { s: v } } = m, rng = this.rng, s = this.data.sensordata as Float64Array;
    const put = (a: number, x: number) => { const n = clamp(Math.round(x), -32768, 32767) & 0xffff; regs[a] = n & 255; regs[a + 1] = n >> 8; };
    const cx = regs[0x10], cg = regs[0x11], og = ODR[cg >> 4] ?? 0, ox = ODR[cx >> 4] ?? 0;
    if (og && this.timeUs >= m.nextG) {
      m.nextG = Math.max(m.nextG + 1e6 / og, this.timeUs - STEP_US);
      const lsb = cg & 2 ? 4.375e-3 : GYRO_LSB[(cg >> 2) & 3], noise = v.gyroNoise * Math.sqrt(og / 2);
      for (let i = 0; i < 3; i++) put(0x22 + 2 * i, (s[m.adr + i] * DEG * (1 + v.scaleError) + m.gyroBias[i] + noise * rng.normal()) / lsb);
    }
    if (ox && this.timeUs >= m.nextA) {
      m.nextA = Math.max(m.nextA + 1e6 / ox, this.timeUs - STEP_US);
      const lsb = ACCEL_LSB[(cx >> 2) & 3], noise = v.accelNoise * Math.sqrt(ox / 2);
      for (let i = 0; i < 3; i++) put(0x28 + 2 * i, ((s[m.adr + 3 + i] / G) * (1 + v.scaleError) + m.accelBias[i] + noise * rng.normal()) / lsb);
    }
  }
  private range(s: Sim['sonars'][number]) {
    const p = s.body * 3, m = (this.data.xmat as Float64Array).slice(s.body * 9, s.body * 9 + 9), x = this.data.xpos as Float64Array;
    const turn = (v: Vec3) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
    const o = turn(s.local), from = [x[p] + o[0], x[p + 1] + o[1], x[p + 2] + o[2]];
    let best = Infinity;
    for (const d of s.dir) { const r = this.mj.mj_ray(this.model, this.data, from, turn(d), null as unknown as number[], true, s.body, new Int32Array(1), null); if (r >= 0) best = Math.min(best, r); }
    s.last = best > s.r.s.range ? Infinity : Math.max(s.r.s.min, best + s.r.s.noise * this.rng.normal());
    return s.last;
  }

  /**
   * 某支腳現在的電位與累計邊緣數，不花時間；給 Arduino 的 attachInterrupt 在下一次硬體呼叫時補送中斷（src/arduino/runtime.ts）。
   * 編碼器的腳：count 是四倍頻計數（A、B 相由它換算）；轉速脈衝的腳：edges 是一上一下各算一次；其他腳 edges 為 NaN。
   */
  peek(pin: number, pullUp: boolean): { level: number; edges: number; count?: number; phase?: 'a' | 'b' } {
    for (const [id, w] of Object.entries(this.planned.circuit.encoders)) {
      if (w.a !== pin && w.b !== pin) continue;
      const count = Math.floor((this.jointAngle(id) / (2 * Math.PI)) * this.R.get(id)!.s.cpr), p = ((count % 4) + 4) % 4, phase = w.a === pin ? 'a' : 'b';
      return { level: phase === 'a' ? +(p === 1 || p === 2) : +(p >= 2), edges: count, count, phase };
    }
    const sw = this.switches.filter((x) => x.pin === pin);
    if (sw.length) return { level: sw.some((x) => this.data.sensordata[x.adr] > x.force) ? 0 : pullUp ? 1 : 0, edges: NaN };
    const e = this.engines.find((x) => x.io.RPM === pin);
    if (e) return { level: 0, edges: 2 * Math.floor((e.turns / (2 * Math.PI)) * e.j.r.s.ppr) };
    return { level: this.pins.get(pin) ?? (pullUp ? 1 : 0), edges: NaN };
  }

  // ── 給 machine 模組用的硬體介面（每次呼叫都會花時間）
  private cost(us = 0) { this.advance((this.brain?.callTime ?? 40) + us); }
  private imuAt(sda: number, scl: number) { return this.imus.find((i) => i.sda === sda && i.scl === scl); }
  readonly hw = {
    sleep_us: (us: number) => { this.advance(Math.max(0, us)); },
    ticks_us: () => Math.floor(this.nowUs()),
    pin_write: (id: number, v: number) => {
      const was = this.pins.get(id) ?? 0;
      this.pwm.delete(id); this.pins.set(id, v ? 1 : 0); this.cost();
      if (was && !v) for (const s of this.sonars) if (s.trig === id) { this.range(s); s.fired = this.nowUs(); }
    },
    pin_read: (id: number, pull: number) => {
      this.cost();
      const s = this.switches.filter((x) => x.pin === id);
      if (s.length) return s.some((x) => this.data.sensordata[x.adr] > x.force) ? 0 : pull === 2 ? 1 : 0;
      return this.pins.get(id) ?? (pull === 2 ? 1 : 0);
    },
    pwm_write: (id: number, duty: number, freq: number) => { this.pwm.set(id, { duty: clamp(duty, 0, 65535) / 65535, freq }); this.cost(); },
    pwm_off: (id: number) => { this.pwm.delete(id); this.cost(); },
    /** false 代表匯流排上沒有這個裝置（實機會是 ENODEV） */
    i2c_probe: (sda: number, scl: number, addr: number) => addr === 0x6b && !!this.imuAt(sda, scl),
    i2c_read: (sda: number, scl: number, reg: number, n: number, freq: number) => {
      this.cost(((3 + n) * 9 * 1e6) / freq); // 位址＋暫存器＋重新起始位址＋資料，每位元組 9 個時脈
      const r = this.imuAt(sda, scl)!.regs;
      return Array.from({ length: n }, (_, i) => r[(reg + i) & 0x7f]);
    },
    i2c_write: (sda: number, scl: number, reg: number, byte: number, freq: number) => { if (reg >= 0x10 && reg <= 0x19) this.imuAt(sda, scl)!.regs[reg] = byte; this.cost((3 * 9 * 1e6) / freq); },
    /** 4 倍頻計數；腳位沒接編碼器就永遠是 0，A、B 對調則方向相反 */
    encoder: (a: number, b: number) => {
      this.cost();
      for (const [id, w] of Object.entries(this.planned.circuit.encoders)) {
        if (w.a === null || w.b === null) continue;
        const sign = a === w.a && b === w.b ? 1 : a === w.b && b === w.a ? -1 : 0;
        if (sign) return sign * Math.floor((this.jointAngle(id) / (2 * Math.PI)) * this.R.get(id)!.s.cpr);
      }
      return 0;
    },
    counter: (id: number) => {
      this.cost();
      const e = this.engines.find((x) => x.io.RPM === id);
      return e ? Math.floor((e.turns / (2 * Math.PI)) * e.j.r.s.ppr) : 0;
    },
    /** HC-SR04 的回波：觸發後約 0.46 ms 開始，長度＝來回時間（58 µs/cm） */
    pulse_us: (id: number, level: number, timeout: number) => {
      const s = this.sonars.find((x) => x.echo === id);
      if (!s || !level || s.fired < 0) { this.advance(timeout); return -2; }
      s.fired = -1;
      const long = Number.isFinite(s.last) ? Math.round(s.last * 5800) : 38000;
      this.advance(460 + Math.min(long, timeout));
      return long > timeout ? -1 : long;
    },
    uart_write: (tx: number, baud: number, data: string) => {
      const bytes = data.match(/../g)?.map((h) => parseInt(h, 16)) ?? [], us = (bytes.length * 1e7) / baud;
      this.cost(20);
      const b = this.buses.find((x) => x.tx === tx);
      if (!b || baud !== 1_000_000) return; // 伺服出廠鮑率 1 Mbps
      const at = Math.max(this.nowUs(), b.freeAt) + us;
      b.inbox.push(...bytes);
      const reply = busTalk(b.inbox, b.servos);
      reply.forEach((x, i) => b.queue.push({ at: at + 50 + i * 10, b: x }));
      b.freeAt = at + (reply.length ? 50 + reply.length * 10 : 0);
    },
    uart_any: (rx: number) => { this.cost(); const t = this.nowUs(); return this.buses.find((x) => x.rx === rx)?.queue.filter((q) => q.at <= t).length ?? 0; },
    /** 最多等 timeout µs，收滿 n 個就回來 */
    uart_read: (rx: number, n: number, timeout: number) => {
      this.cost();
      const b = this.buses.find((x) => x.rx === rx), end = this.nowUs() + timeout;
      if (!b) { this.advance(timeout); return ''; }
      const last = b.queue[Math.min(n, b.queue.length) - 1];
      const until = b.queue.length >= n && last.at <= end ? last.at : end;
      if (until > this.nowUs()) this.advance(until - this.nowUs());
      const now = this.nowUs() + 1e-6, got = b.queue.filter((q) => q.at <= now).length;
      return hex(b.queue.splice(0, Math.min(n, got)).map((q) => q.b));
    },
  };

  // ── 給介面看的數值
  private defineChannels() {
    const add = (group: string, key: string, label: string, unit: string, read: () => number) => { this.channels.push({ group, key, label, unit }); this.reads.push(read); };
    const name = (id: string) => this.R.get(id)!.part.name, q = (j: Joint) => this.data.qpos[j.q] as number, w = (j: Joint) => this.data.qvel[j.v] as number;
    if (this.main !== null) {
      const p = (i: number) => (this.data.xipos as Float64Array)[this.main! * 3 + i];
      add('主體', 'pitch', '前傾角', '°', () => this.pitch() * DEG); add('主體', 'tilt', '傾斜', '°', () => this.tiltNow * DEG); add('主體', 'turn', '偏轉', '°', () => this.turned * DEG); add('主體', 'speed', '前進速度', 'm/s', () => this.speed());
      add('主體', 'x', '位置 x', 'm', () => p(0) - this.start[0]); add('主體', 'y', '位置 y', 'm', () => p(1) - this.start[1]); add('主體', 'z', '重心高', 'm', () => p(2));
    }
    for (const [id, c] of this.cells) { add(name(id), `${id}.v`, '電壓', 'V', () => c.v); add(name(id), `${id}.i`, '電流', 'A', () => c.amps); }
    for (const [id, r] of this.regs) if (this.R.get(id)!.part.type === 'regulator') { add(name(id), `${id}.v`, '輸出電壓', 'V', () => r.v); add(name(id), `${id}.i`, '輸出電流', 'A', () => r.amps); }
    for (const m of this.motors) { const g = name(m.j.id), k = m.j.id; add(g, `${k}.duty`, '輸出', '%', () => m.duty * 100); add(g, `${k}.i`, '電流', 'A', () => m.amps); add(g, `${k}.w`, '轉速', 'rpm', () => w(m.j) * RPM); add(g, `${k}.t`, '扭力', 'N·m', () => m.j.torque); }
    for (const s of this.servos) { const g = name(s.j.id), k = s.j.id; add(g, `${k}.q`, '角度', '°', () => q(s.j) * DEG); add(g, `${k}.goal`, '目標', '°', () => (s.goal ?? q(s.j)) * DEG); add(g, `${k}.i`, '電流', 'A', () => s.amps); add(g, `${k}.t`, '扭力', 'N·m', () => s.j.torque); }
    for (const m of this.steppers) { const g = name(m.j.id), k = m.j.id; add(g, `${k}.rate`, '步進脈衝', '步/s', () => m.rate); add(g, `${k}.lost`, '累計失步', '全步', () => m.st.lost); add(g, `${k}.i`, '電流', 'A', () => m.amps); add(g, `${k}.w`, '轉速', 'rpm', () => w(m.j) * RPM); }
    for (const m of this.brushless) { const g = name(m.j.id), k = m.j.id; add(g, `${k}.cmd`, '油門', '%', () => m.cmd * 100); add(g, `${k}.i`, '電流', 'A', () => m.amps); add(g, `${k}.w`, '轉速', 'rpm', () => w(m.j) * RPM); add(g, `${k}.t`, '扭力', 'N·m', () => m.j.torque); }
    for (const e of this.engines) { const g = name(e.j.id), k = e.j.id; add(g, `${k}.w`, '轉速', 'rpm', () => w(e.j) * RPM); add(g, `${k}.t`, '淨扭力', 'N·m', () => e.net); add(g, `${k}.intake`, '進氣', '%', () => e.intake * 100); add(g, `${k}.gps`, '油耗', 'g/s', () => e.gps); add(g, `${k}.fuel`, '剩餘油量', 'kg', () => e.tank?.kg ?? 0); }
    for (const b of this.boxes) { add(name(b.id), `${b.id}.gear`, '檔位（−1 為倒檔）', '', () => b.gear); add(name(b.id), `${b.id}.clutch`, '離合器接合', '%', () => b.clutch * 100); }
    for (const b of this.brakes) { add(name(b.j.id), `${b.j.id}.w`, '轉速', 'rpm', () => w(b.j) * RPM); add(name(b.j.id), `${b.j.id}.brake`, '煞車', '%', () => b.pos * 100); }
    for (const j of this.joints.values()) if (!j.r.type.device && j.r.joint!.type !== 'ball') { const lin = j.r.joint!.type === 'slide'; add(name(j.id), `${j.id}.q`, lin ? '位置' : '角度', lin ? 'mm' : '°', () => q(j) * (lin ? 1000 : DEG)); }
    for (const h of this.heats) add(name(h.id), `${h.id}.temp`, h.kind === 'winding' ? (h.sensor ? '內部溫度' : '繞組溫度') : '溫度', '°C', () => h.watched);
    for (const s of this.sonars) add(s.r.part.name, `${s.r.part.id}.d`, '距離', 'm', () => (Number.isFinite(s.last) ? s.last : s.r.s.range));
  }
  read() { return this.reads.map((f) => f()); }
  value(key: string) { return this.reads[this.channels.findIndex((c) => c.key === key)](); }
  /** 每個剛體的位置與方向，七個數一組 */
  bodies() {
    const out = new Float32Array(this.bodyIds.length * 7), p = this.data.xpos as Float64Array, q = this.data.xquat as Float64Array;
    this.bodyIds.forEach((b, i) => { for (let k = 0; k < 3; k++) out[i * 7 + k] = p[b * 3 + k]; for (let k = 0; k < 4; k++) out[i * 7 + 3 + k] = q[b * 4 + k]; });
    return out;
  }
  partStats(): PartStat[] {
    const n = Math.max(1, this.stats.steps), m = new Map(this.motors.map((x) => [x.j.id, x])), s = new Map(this.servos.map((x) => [x.j.id, x]));
    return [...this.joints.values()].filter((j) => m.has(j.id) || s.has(j.id)).map((j) => ({ id: j.id, peakTorque: j.peak, rmsTorque: Math.sqrt(j.sum2 / n), peakCurrent: m.get(j.id)?.peakAmps ?? s.get(j.id)!.peakAmps, rmsCurrent: Math.sqrt(j.sum2 / n) / j.r.s.torquePerAmp }));
  }
  /** 用最先沒電的那顆電池換算續航（小時） */
  endurance() { const t = this.timeUs / 1e6; return Math.min(Infinity, ...[...this.cells.values()].map((c) => (c.charge > 0 ? (c.r.s.capacity * c.r.s.usable) / (c.charge / t) : Infinity))); }
  batteryStats() { return [...this.cells].map(([id, c]) => ({ id, peak: c.peak, limit: c.r.s.surge ?? c.r.s.maxCurrent })); }
}
