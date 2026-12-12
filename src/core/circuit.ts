/**
 * 電路檢查。線只是把兩個端子連在一起；電壓、供電、訊號去向全部由連通關係和腳位角色推出來，
 * 所以任何零件、任何接法都能判斷，不是拿標準答案比對。
 */
import type { Doc, Resolved, ResolvedMap, Wire } from './doc.ts';
import type { DeviceKind, Pin, PinRole } from './types.ts';

/** 電從哪裡來：串聯的電池，中間可能經過一個降壓模組 */
export interface Feed { batteries: string[]; regulator: string | null; volts: number }
export interface BusLink { adapter: string; tx: number; rx: number; servos: string[] }
export interface Circuit {
  /** 有電的控制板 */
  controller: string | null;
  /** 有電的零件 → 電源；驅動板記的是馬達電源 */
  feeds: Record<string, Feed>;
  imus: Record<string, { sda: number; scl: number }>;
  drivers: Record<string, { ina: number | null; inb: number | null; pwm: number | null }>;
  motors: Record<string, { driver: string; sign: 1 | -1 }>;
  encoders: Record<string, { a: number | null; b: number | null }>;
  /** 其他零件的訊號腳 → ESP32 腳號 */
  io: Record<string, Record<string, number | null>>;
  buses: BusLink[];
  /** 步進馬達 → 驅動器（sign：線對調時反轉）；無刷馬達 → 電調 */
  steppers: Record<string, { driver: string; sign: 1 | -1 }>;
  bldcs: Record<string, { esc: string; sign: 1 | -1 }>;
  /** 沒接到 ESP32 的控制腳的固定電位（1 高、0 低、null 浮接），例如步進驅動器的 EN、RST、SLP */
  levels: Record<string, Record<string, 0 | 1 | null>>;
}
export interface Issue { danger: boolean; text: string; pins: string[] }
export interface Analysis {
  circuit: Circuit; issues: Issue[];
  /** 沒有會燒壞東西的接法 */
  safe: boolean;
  /** 安全，而且 ESP32 會開機 */
  ready: boolean;
}
export const splitPin = (t: string): [string, string] => { const i = t.indexOf('.'); return [t.slice(0, i), t.slice(i + 1)]; };
export const pinText = (p: Pin) => p.label ?? p.name;
export const pinOf = (R: ResolvedMap, t: string) => { const [d, n] = splitPin(t); return R.get(d)?.pins.find((p) => p.name === n); };
export const fullLabel = (R: ResolvedMap, t: string) => { const p = pinOf(R, t); return `${R.get(splitPin(t)[0])?.part.name ?? '？'} ${p ? pinText(p) : ''}`; };
const GPIO_MAX = 3.6;
/** 各種零件的訊號腳，還沒接時要提醒 */
const SIGNALS: Partial<Record<DeviceKind, string[]>> = { stepDriver: ['STEP', 'DIR'], esc: ['SIG'], pwmServo: ['SIG'], engine: ['THR', 'IGN', 'START', 'RPM'], gearbox: ['CLT', 'SEL'], brake: ['BRK'], sonar: ['TRIG', 'ECHO'], switch: ['NO'] };

export function wireColor(R: ResolvedMap, [a, b]: Wire) {
  const p = pinOf(R, a), q = pinOf(R, b);
  for (const x of [p, q]) if (x && x.role !== 'source' && x.role !== 'gnd' && x.color) return x.color;
  if (p?.role === 'gnd' || q?.role === 'gnd') return '#1c1f1e';
  const s = [p, q].find((x) => x?.role === 'source') as (Pin & { role: 'source' }) | undefined;
  if (s) return s.needs ? (s.typical > 4 || s.typical === 0 ? '#d9622b' : '#b0427e') : '#c8322b';
  return '#3a7f8c';
}

export function analyze(doc: Pick<Doc, 'wires'>, R: ResolvedMap): Analysis {
  // ── 連通關係
  const parent = new Map<string, string>();
  const find = (t: string): string => { let r = t; while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!; return r; };
  const join = (a: string, b: string) => { const x = find(a), y = find(b); if (x !== y) parent.set(x, y); };
  for (const [a, b] of doc.wires) join(a, b);
  interface Term { t: string; id: string; pin: Pin; r: Resolved }
  const all: Term[] = [...R].flatMap(([id, r]) => r.pins.filter((p) => p.role !== 'nc').map((pin) => ({ t: `${id}.${pin.name}`, id, pin, r })));
  // 同一塊板子的地本來就相通；接觸開關的 COM 只有一支
  for (const [id, r] of R) { const g = r.pins.filter((p) => p.role === 'gnd'); for (let i = 1; i < g.length; i++) join(`${id}.${g[0].name}`, `${id}.${g[i].name}`); }
  const same = (a: string, b: string) => find(a) === find(b);
  const nets = new Map<string, Term[]>();
  for (const x of all) { const k = find(x.t); nets.set(k, [...(nets.get(k) ?? []), x]); }
  const on = (t: string) => (nets.get(find(t)) ?? []).filter((x) => x.t !== t);
  const L = (t: string) => fullLabel(R, t);
  const of = (k: DeviceKind) => [...R.values()].filter((r) => r.type.device === k);
  const role = <K extends PinRole['role']>(k: K) => all.filter((x): x is Term & { pin: Pin & { role: K } } => x.pin.role === k);

  const issues: Issue[] = [];
  const danger = (text: string, ...pins: string[]) => { if (!issues.some((i) => i.text === text)) issues.push({ danger: true, text, pins }); };
  const problem = (text: string, ...pins: string[]) => { if (!issues.some((i) => i.text === text)) issues.push({ danger: false, text, pins }); };

  // ── 電池：可串聯。沒有接到別顆電池正極的負極就是地
  const volts = new Map<string, number>(), feed = new Map<string, Feed>(), ground = new Set<string>();
  const cells = of('battery').map((r) => ({ id: r.part.id, plus: `${r.part.id}.+`, minus: `${r.part.id}.-`, v: r.s.full }));
  for (const c of cells) if (same(c.plus, c.minus)) danger(`${L(c.plus)} 直接接到地，會短路`, c.plus, c.minus);
  const sound = cells.filter((c) => !same(c.plus, c.minus));
  for (const c of cells) if (!sound.some((o) => o !== c && same(o.plus, c.minus))) ground.add(find(c.minus));
  if (sound.length > 1 && !ground.size) danger('電池頭尾相接成一圈，會短路', ...sound.map((c) => c.plus));
  const level = new Map<string, { v: number; chain: string[] }>([...ground].map((g) => [g, { v: 0, chain: [] }]));
  for (let k = 0; k < sound.length; k++) for (const c of sound) { const lo = level.get(find(c.minus)); if (lo && !level.has(find(c.plus))) level.set(find(c.plus), { v: lo.v + c.v, chain: [...lo.chain, c.id] }); }
  for (const c of sound) for (const o of sound) if (c.id < o.id && same(c.plus, o.plus)) danger(`${L(c.plus)} 和 ${L(o.plus)} 接在一起，不同電源會互相灌電`, c.plus, o.plus);
  for (const [net, l] of level) if (l.chain.length) { volts.set(net, l.v); feed.set(net, { batteries: l.chain, regulator: null, volts: l.v }); }
  const grounded = (t: string) => ground.has(find(t));
  const V = (t: string) => volts.get(find(t)) ?? 0;
  const gndOf = (r: Resolved) => { const g = r.pins.find((p) => p.role === 'gnd'); return g ? `${r.part.id}.${g.name}` : null; };
  const supplied = (r: Resolved) => { const g = gndOf(r); return (!g || grounded(g)) && r.pins.every((p) => p.role !== 'supply' || (V(`${r.part.id}.${p.name}`) >= p.min - 1e-9 && V(`${r.part.id}.${p.name}`) <= p.max + 1e-9)); };

  // ── 由電池往下推：降壓板、轉接板、ESP32 的 3V3
  const sources = role('source');
  for (let k = 0; k < 4; k++) for (const s of sources) {
    if (!s.pin.needs || volts.has(find(s.t)) || grounded(s.t) || !supplied(s.r)) continue;
    const inPin = s.r.pins.find((p) => p.role === 'supply'), from = inPin && feed.get(find(`${s.id}.${inPin.name}`));
    if (!from) continue;
    const v = s.r.type.device === 'busAdapter' ? from.volts : s.pin.volts;
    volts.set(find(s.t), v);
    feed.set(find(s.t), s.r.type.device === 'regulator' ? { batteries: from.batteries, regulator: s.id, volts: v } : { ...from, volts: v });
  }
  for (const s of sources) {
    if (s.pin.needs && grounded(s.t)) danger(`${L(s.t)} 直接接到地，會短路`, s.t);
    for (const o of sources) if (s.t < o.t && same(s.t, o.t) && (s.pin.needs || o.pin.needs)) danger(`${L(s.t)} 和 ${L(o.t)} 接在一起，不同電源會互相灌電`, s.t, o.t);
  }
  for (const g of role('gnd')) if (g.r.type.device !== 'battery') for (const s of sources) if (same(g.t, s.t)) { const series = s.r.type.device === 'battery' && grounded(s.t); if (!series) danger(`${L(g.t)} 接到 ${L(s.t)}，電源接反`, g.t, s.t); }
  if (ground.size > 1 && cells.length > 1) { const used = cells.filter((c) => ground.has(find(c.minus)) && on(c.minus).length); if (new Set(used.map((c) => find(c.minus))).size > 1) problem('兩顆電池沒有共地，中間的訊號不會通', ...used.map((c) => c.minus)); }
  for (const s of role('supply')) if (V(s.t) > s.pin.max + 1e-9) danger(`${L(s.t)} 最高 ${s.pin.max} V，現在接到 ${+V(s.t).toFixed(2)} V`, s.t);

  const boards = of('esp32'), brain = boards.find(supplied) ?? null;
  const shifterOn = (r: Resolved) => supplied(r) && V(`${r.part.id}.HV`) > V(`${r.part.id}.LV`);

  // ── 訊號電壓
  const signal = (x: Term): number => {
    const p = x.pin;
    if (p.role === 'out') return p.ref ? V(`${x.id}.${p.ref}`) : p.volts ?? 0;
    if (p.role === 'io') return V(`${x.id}.${p.ref}`);
    if (p.role === 'high') return V(`${x.id}.HV`);
    if (p.role === 'low') return V(`${x.id}.LV`);
    if (p.role === 'bus') return 5;
    return 0;
  };
  const gpios = role('gpio');
  for (const g of gpios) {
    const v = V(g.t);
    if (v > GPIO_MAX) danger(`${L(g.t)} 直接接到 ${+v.toFixed(2)} V，會燒壞`, g.t);
    for (const o of on(g.t)) if (signal(o) > GPIO_MAX) danger(`${L(o.t)} 是 ${+signal(o).toFixed(2)} V 訊號，${L(g.t)} 只能承受 3.3 V`, o.t, g.t);
    if (grounded(g.t) || (v > 0 && v <= GPIO_MAX)) problem(`${L(g.t)} 直接接在電源或地上，程式設成輸出時會短路`, g.t);
    const twin = on(g.t).find((o) => o.pin.role === 'gpio' && o.t > g.t);
    if (twin) problem(`${L(g.t)} 和 ${L(twin.t)} 接在一起`, g.t, twin.t);
  }
  for (const e of role('out')) {
    if (e.r.type.device === 'switch') { if (V(e.t) > 0) danger(`${L(e.t)} 接到電源，壓下開關就會短路`, e.t); continue; }
    if (grounded(e.t) || V(e.t) > 0) danger(`${L(e.t)} 是輸出，不能接電源或地`, e.t);
    const other = on(e.t).find((o) => o.pin.role === 'out' && o.r.type.device !== 'switch' && o.t > e.t);
    if (other) danger(`${L(e.t)} 和 ${L(other.t)} 兩個輸出接在一起`, e.t, other.t);
    const h = on(e.t).find((o) => o.pin.role === 'high');
    if (h && V(`${h.id}.HV`) > 0 && signal(e) > V(`${h.id}.HV`) + 0.3) danger(`${L(e.t)} 的 ${+signal(e).toFixed(2)} V 訊號高於${h.r.part.name} HV`, e.t, `${h.id}.HV`);
    const lo = on(e.t).find((o) => o.pin.role === 'low' || (o.r.type.device === 'shifter' && o.pin.name === 'LV'));
    if (lo && signal(e) > GPIO_MAX) danger(`${L(e.t)} 要接高壓側 H1–H4，不是低壓側`, e.t, lo.t);
  }
  for (const i of [...role('in'), ...role('bus'), ...role('io')]) if (V(i.t) > 5.5) danger(`${L(i.t)} 是訊號腳，現在接到 ${+V(i.t).toFixed(2)} V`, i.t);
  for (const b of role('bus')) if (on(b.t).some((o) => o.pin.role === 'in' || o.pin.role === 'out')) problem(`${L(b.t)} 是伺服匯流排，只能接伺服和轉接板的 DATA`, b.t);

  // ── 馬達輸出
  for (const o of role('bridge')) {
    const bad = on(o.t).find((x) => x.pin.role !== 'motor');
    if (bad && !(bad.pin.role === 'bridge' && bad.t < o.t)) danger(`${L(o.t)} 是大電流輸出，不能接到 ${L(bad.t)}`, o.t, bad.t);
  }
  for (const m of role('motor')) {
    const n = on(m.t), bad = n.find((x) => x.pin.role !== 'bridge' && x.pin.role !== 'motor');
    if (bad && !n.some((x) => x.pin.role === 'bridge')) danger(`${L(m.t)} 只能接驅動板的 OUTA、OUTB，不能接 ${L(bad.t)}`, m.t, bad.t);
  }

  // ── 訊號去向：可以穿過有電的電平轉換板
  const gpioAt = (t: string, through = true): number | null => {
    const n = [...(nets.get(find(t)) ?? [])], g = n.find((x) => x.pin.role === 'gpio' && x.r === brain);
    if (g) return (g.pin as Pin & { role: 'gpio' }).io;
    if (through) for (const x of n) if ((x.pin.role === 'high' || x.pin.role === 'low') && shifterOn(x.r)) { const r = gpioAt(`${x.id}.${x.pin.role === 'high' ? 'L' : 'H'}${x.pin.ch}`, false); if (r !== null) return r; }
    return null;
  };
  const c: Circuit = { controller: brain?.part.id ?? null, feeds: {}, imus: {}, drivers: {}, motors: {}, encoders: {}, io: {}, buses: [], steppers: {}, bldcs: {}, levels: {} };
  const inputOnly = (io: number | null) => io !== null && io >= 34;
  const bridges = of('driver');
  for (const r of R.values()) {
    const id = r.part.id, k = r.type.device, name = r.part.name, ok = supplied(r), pin = (n: string) => `${id}.${n}`;
    if (!k || k === 'battery') continue;
    const power = r.pins.find((p) => p.role === 'supply');
    if (ok && power && feed.has(find(pin(power.name)))) c.feeds[id] = feed.get(find(pin(power.name)))!;
    const powerPins = r.pins.filter((p) => p.role === 'supply' || p.role === 'gnd').map((p) => pin(p.name));
    if (k === 'driver') {
      const f = feed.get(find(pin('VIN')));
      if (!ok || !f) problem(`${name}沒有供電：VIN、GND、VDD 都要接`, pin('VIN'), pin('GND'), pin('VDD'));
      else { c.feeds[id] = f; c.drivers[id] = { ina: gpioAt(pin('INA')), inb: gpioAt(pin('INB')), pwm: gpioAt(pin('PWM')) }; }
      for (const n of ['INA', 'INB', 'PWM']) { const g = gpioAt(pin(n)); if (g === null) problem(`${L(pin(n))} 沒接到 ESP32`, pin(n)); else if (inputOnly(g)) problem(`${L(pin(n))} 接到 IO${g}，這支腳只能輸入，推不動驅動板`, pin(n)); }
    } else if (k === 'dcmotor') {
      for (const d of bridges) {
        const a = `${d.part.id}.OUTA`, b = `${d.part.id}.OUTB`;
        if (same(pin('M1'), pin('M2'))) break;
        if (same(a, pin('M1')) && same(b, pin('M2'))) c.motors[id] = { driver: d.part.id, sign: 1 };
        else if (same(a, pin('M2')) && same(b, pin('M1'))) c.motors[id] = { driver: d.part.id, sign: -1 };
      }
      if (!c.motors[id]) problem(`${name}的紅、黑線沒接好`, pin('M1'), pin('M2'));
      const any = ['VCC', 'A', 'B'].some((n) => on(pin(n)).length);
      if (!ok) problem(`${name}的編碼器沒有供電：VCC 至少 3.5 V${any ? '' : '（不用編碼器可以忽略）'}`, pin('VCC'), pin('GND'));
      else {
        const e = { a: gpioAt(pin('A')), b: gpioAt(pin('B')) };
        c.encoders[id] = e;
        if (e.a === null || e.b === null) problem(`${name}編碼器的 A、B 沒有經過電平轉換板接到 ESP32`, pin('A'), pin('B'));
      }
    } else if (k === 'stepper') {
      // 兩組線圈各自接到驅動器的一組輸出；整組對調或一組裡兩條對調都會反轉
      const coil = (a: string, b: string) => {
        for (const d of of('stepDriver')) for (const [x, y] of [['1A', '1B'], ['2A', '2B']] as const) {
          const da = `${d.part.id}.${x}`, db = `${d.part.id}.${y}`;
          if (same(pin(a), da) && same(pin(b), db)) return { d: d.part.id, n: x[0], s: 1 };
          if (same(pin(a), db) && same(pin(b), da)) return { d: d.part.id, n: x[0], s: -1 };
        }
        return null;
      };
      const A = coil('1A', '1B'), B = coil('2A', '2B');
      if (!A || !B || A.d !== B.d || A.n === B.n) problem(`${name}的四條線要接到同一塊步進驅動器：1A、1B 一組，2A、2B 一組`, pin('1A'), pin('1B'), pin('2A'), pin('2B'));
      else c.steppers[id] = { driver: A.d, sign: (A.s * B.s * (A.n === '1' ? 1 : -1)) as 1 | -1 };
    } else if (k === 'bldc') {
      // 三條相線各接電調一條輸出；奇數次對調（換任兩條）反轉
      let hit: { esc: string; sign: 1 | -1 } | null = null;
      for (const e of of('esc')) {
        const to = (['A', 'B', 'C'] as const).map((n) => ['A', 'B', 'C'].findIndex((m) => same(pin(n), `${e.part.id}.${m}`)));
        if (to.some((x) => x < 0) || new Set(to).size < 3) continue;
        const odd = (to[0] > to[1] ? 1 : 0) + (to[0] > to[2] ? 1 : 0) + (to[1] > to[2] ? 1 : 0);
        hit = { esc: e.part.id, sign: odd % 2 ? -1 : 1 };
      }
      if (!hit) problem(`${name}的三條相線 A、B、C 要各接到同一顆電調的 A、B、C${r.type.desc.includes('FOC') ? '（這顆要用 FOC 驅動器，目前零件庫的 FOC 驅動器還沒有腳位）' : ''}`, pin('A'), pin('B'), pin('C'));
      else c.bldcs[id] = hit;
    } else if (k === 'imu') {
      const sda = gpioAt(pin('SDA')), scl = gpioAt(pin('SCL'));
      if (!ok) problem(`${name}沒有供電`, pin('VIN'), pin('GND'));
      else if (sda === null || scl === null || sda === scl) problem(`${name}的 SDA、SCL 沒接到 ESP32`, pin('SDA'), pin('SCL'));
      else if (inputOnly(sda) || inputOnly(scl)) problem(`${name}的 SDA、SCL 不能接只能輸入的腳`, pin('SDA'), pin('SCL'));
      else c.imus[id] = { sda, scl };
    } else if (k === 'shifter') {
      if (!shifterOn(r)) problem(`${name}沒有供電：LV 接 3V3，HV 接 5 V`, pin('LV'), pin('HV'));
    } else if (k === 'regulator') {
      if (!ok) problem(`${name}沒有供電`, ...powerPins);
    } else if (k === 'busAdapter') {
      const tx = gpioAt(pin('TX')), rx = gpioAt(pin('RX'));
      if (!ok) problem(`${name}沒有供電`, ...powerPins);
      if (tx === null || rx === null) problem(`${name}的 TX、RX 沒接到 ESP32`, pin('TX'), pin('RX'));
      else if (inputOnly(tx)) problem(`${name}的 TX 接到 IO${tx}，這支腳只能輸入，送不出指令`, pin('TX'));
      else if (ok) c.buses.push({ adapter: id, tx, rx, servos: of('busServo').filter((s) => supplied(s) && same(`${s.part.id}.DATA`, pin('DATA'))).map((s) => s.part.id) });
    } else if (k === 'busServo') {
      if (!ok) problem(`${name}沒有供電`, ...powerPins);
      if (!on(pin('DATA')).some((x) => x.r.type.device === 'busAdapter')) problem(`${name}的 DATA 沒接到轉接板`, pin('DATA'));
    } else if (k !== 'esp32') {
      if (k !== 'switch' && !ok) problem(`${name}沒有供電`, ...powerPins);
      if (k === 'switch' && !grounded(pin('COM'))) problem(`${L(pin('COM'))} 沒有接地`, pin('COM'));
      const auto = k === 'gearbox' && r.s.auto > 0;
      if (ok) c.io[id] = {};
      for (const n of SIGNALS[k] ?? []) {
        const g = gpioAt(pin(n)), p = r.pins.find((x) => x.name === n)!;
        if (ok) c.io[id][n] = g;
        if (g === null) { if (!auto) problem(`${L(pin(n))} 沒接到 ESP32`, pin(n)); } else if (p.role === 'in' && inputOnly(g)) problem(`${L(pin(n))} 接到 IO${g}，這支腳只能輸入`, pin(n));
      }
      // EN、RST、SLP：接到 ESP32 由程式控制；否則看接的電源、地，或板上的上下拉
      if (k === 'stepDriver' && ok) {
        const fixed = (n: string): 0 | 1 | null => {
          const t = pin(n), p = r.pins.find((x) => x.name === n) as { pull?: 'up' | 'down' } | undefined;
          if (V(t) >= 2) return 1;
          if (grounded(t)) return 0;
          return p?.pull === 'up' ? 1 : p?.pull === 'down' ? 0 : null;
        };
        const lv: Record<string, 0 | 1 | null> = {};
        for (const n of ['EN', 'RST', 'SLP']) { if (!r.pins.some((x) => x.name === n)) continue; const g = gpioAt(pin(n)); c.io[id][n] = g; if (g === null) lv[n] = fixed(n); }
        // RST 跳線到 SLP：浮接的那支跟著另一支的電位
        // （同一條線若接到 ESP32，上面 gpioAt 已經兩支都找到同一支 GPIO）
        if (lv.RST === null && 'SLP' in lv && same(pin('RST'), pin('SLP'))) lv.RST = lv.SLP;
        c.levels[id] = lv;
        for (const n of ['RST', 'SLP'] as const) if (n in lv) {
          if (lv[n] === 0) problem(`${L(pin(n))} 是低電位，驅動器不會動：接到 3.3 V 或 ESP32 並設成高`, pin(n));
          else if (lv[n] === null) problem(`${L(pin(n))} 浮接，驅動器不一定會動：接到 3.3 V、旁邊的 SLP 或 ESP32`, pin(n));
        }
        if (lv.EN === 1) problem(`${L(pin('EN'))} 接到高電位，驅動器輸出一直關著`, pin('EN'));
        else if (lv.EN === null) problem(`${L(pin('EN'))} 浮接（晶片沒有內部下拉），建議接 GND 或 ESP32`, pin('EN'));
      }
    }
  }
  for (const b of c.buses) {
    const ids = new Map<number, string>();
    for (const s of b.servos) { const n = R.get(s)!.d.id, o = ids.get(n); if (o) problem(`${R.get(o)!.part.name} 和 ${R.get(s)!.part.name} 的匯流排 ID 都是 ${n}`, `${o}.DATA`, `${s}.DATA`); ids.set(n, s); }
  }
  const onI2c = new Map<string, string>();
  for (const [id, w] of Object.entries(c.imus)) { const k = `${w.sda},${w.scl}`, o = onI2c.get(k); if (o) problem(`${R.get(o)!.part.name} 和 ${R.get(id)!.part.name} 的 I2C 位址相同，不能接同一組腳`, `${o}.SDA`, `${id}.SDA`); onI2c.set(k, id); }
  if (boards.length > 1) problem('有兩塊以上的 ESP32，只有第一塊有電的會執行程式', ...boards.map((r) => `${r.part.id}.5V`));
  if (boards.length && !brain) { const id = boards[0].part.id; problem('ESP32 沒有電：5V 要接降壓板 VOUT，GND 要共地；降壓板要接電池', `${id}.5V`, `${id}.GND1`); }
  const safe = !issues.some((i) => i.danger);
  return { circuit: c, issues, safe, ready: safe && !!brain };
}
