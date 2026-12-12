/**
 * 線材計算：每條線的長度、線徑、來回壓降、電流，是否合格。
 * 電流優先用 peak（模擬量到的峰值）；沒給就用零件額定值估，結果標 est。
 * 線長優先用 routes.ts 的實際走線；沒有就用兩端腳位的直線距離乘繞線餘量。
 */
import { analyze, splitPin, type Circuit } from './circuit.ts';
import { riderOf } from './compile.ts';
import { rootOf, type Doc, type Placed, type ResolvedMap, type Wire } from './doc.ts';
import { apply, len, sub, type Vec3 } from './math.ts';
import { on, type Param } from './param.ts';
import type { Route } from './routes.ts';
import type { Pin } from './types.ts';

const { b, c, d } = on('2026-12-11');
const B258 = 'ASTM B258（AWG 定義：d = 0.005 in × 92^((36−n)/39)）';
const IEC = 'IEC 60028（國際退火銅標準，20 °C）';
const PS = 'https://www.powerstream.com/Wire_Size.htm 「Maximum amps for chassis wiring」欄（依 Handbook of Electronic Tables and Formulas，單條線、空氣中、不成束；網頁自述為經驗值）';

/** 線材計算用到的全部數值 */
export const HARNESS_PARAMS = {
  rho: b('銅電阻率', 1 / 58, 'Ω·mm²/m', IEC, { note: '100% IACS，退火銅；絞線因絞合多 2–3% 電阻，沒有計入' }),
  alpha: c('銅電阻溫度係數', 0.00393, '1/°C', IEC), // 和 thermal.ts 的 COPPER 同值同來源、同等級
  rise: d('額定電流下的導體溫升', 30, '°C', { note: '假設溫升與電流平方成正比；載流量表沒有寫明溫升基準' }),
  slackRouted: d('繞線餘量（有實際走線）', 1.15, '', { note: '端子壓接、固定、維修餘長的假設' }),
  slackStraight: d('繞線餘量（同一剛體，直線距離）', 1.3, '', { note: '沒有走線時，繞過零件與固定點的假設' }),
  slackJoint: d('繞線餘量（跨關節，直線距離）', 1.6, '', { note: '跨關節要留彎曲餘長；以設計姿勢量直線距離，關節轉到極限時可能更長' }),
  dropFrac: d('容許壓降（來回，相對該線電壓）', 0.05, '', { note: '常用設計準則的假設值；另外還要求受電端扣掉壓降後不低於零件最低電壓（零件規格）' }),
  signal: d('訊號線電流', 0.04, 'A', { note: '假設，ESP32 腳位驅動電流量級；訊號線一律用此值' }),
  logic: d('小型邏輯零件耗電', 0.05, 'A', { note: '感測器、電平轉換板、驅動板邏輯電源、編碼器的假設值' }),
  actuator: d('變速箱、煞車致動器電流', 5, 'A', { note: '零件沒有電流規格時的假設' }),
} satisfies Record<string, Param>;

/** chassis wiring 載流量（A），C 級：第三方整理的經驗表 */
const AMPACITY: Record<number, number> = { 26: 2.2, 24: 3.5, 22: 7, 20: 11, 18: 16, 16: 22, 14: 32, 12: 41, 10: 55, 8: 73, 6: 101, 4: 135, 2: 181 };
export const GAUGES = [26, 24, 22, 20, 18, 16, 14, 12, 10, 8, 6, 4, 2] as const;
export const ampacity = (awg: number): Param => c(`${awg} AWG 載流量`, AMPACITY[awg] ?? 0, 'A', PS, { note: '單條線在空氣中；成束、包在管內或高溫環境要再降額，這裡沒有降額' });
/** AWG 導體直徑（m），ASTM B258 的定義式 */
export const awgDiameter = (awg: number) => 0.005 * 92 ** ((36 - awg) / 39) * 0.0254;
/** 20 °C 每公尺電阻（Ω/m），由直徑與 IEC 60028 電阻率推算 */
export function ohmsPerMeter(awg: number): Param {
  const mm = awgDiameter(awg) * 1000, area = (Math.PI / 4) * mm * mm;
  return c(`${awg} AWG 20 °C 電阻`, HARNESS_PARAMS.rho.value / area, 'Ω/m', `${B258} 的截面積 × ${IEC} 電阻率`);
}
/** 導體溫度 T 時的每公尺電阻 */
export const ohmsAt = (awg: number, t: number) => ohmsPerMeter(awg).value * (1 + HARNESS_PARAMS.alpha.value * (t - 20));

export interface HarnessRow {
  /** 「零件.腳位|零件.腳位」，同 doc.wires 的順序；peak 也可以用這個當鍵 */
  wire: string;
  gauge: string;
  /** 線長 m（含繞線餘量） */
  length: number;
  /** 來回壓降 V */
  drop: number;
  amps: number;
  ok: boolean;
  /** 電流是由額定值估的，不是 peak 給的 */
  est: boolean;
  awg: number;
  /** 這條線的電壓（判斷壓降比例用） */
  volts: number;
  /** 長度來源 */
  lengthFrom: 'route' | 'straight' | 'joint';
  /** 不合格或需要注意的原因 */
  why: string[];
}
export interface HarnessOptions {
  /** routeAll() 的結果，順序同 doc.wires；有就用實際走線長度 */
  routes?: readonly (Route | null)[];
  /** 指定線徑；鍵同 wire（兩端順序不拘），值是 AWG 號數。也會讀 doc.gauges（若有） */
  gauges?: Record<string, number>;
}
/**
 * peak 的鍵可以是：
 * - 線「a|b」（任一順序）：這條線的峰值電流
 * - 腳位「零件.腳位」：該腳位所在網路的峰值電流，網路裡每條線都用這個值
 * - 零件 id：這顆零件的峰值耗電（馬達、伺服、引擎起動馬達…），會沿電源樹往上加
 */
export type Peak = Record<string, number>;

export const wireKey = (w: Wire) => `${w[0]}|${w[1]}`;
const lookup = <T>(m: Record<string, T> | undefined, w: Wire) => m?.[`${w[0]}|${w[1]}`] ?? m?.[`${w[1]}|${w[0]}`];

type Amp = [number, boolean];
const POWER = new Set(['supply', 'source', 'gnd']);

export function harness(doc: Doc, R: ResolvedMap, P: Map<string, Placed>, peak?: Peak, opt: HarnessOptions = {}): HarnessRow[] {
  const H = HARNESS_PARAMS, circuit: Circuit = analyze(doc, R).circuit;
  const pinOf = (t: string): Pin | undefined => { const [id, n] = splitPin(t); return R.get(id)?.pins.find((p) => p.name === n); };
  const role = (t: string) => pinOf(t)?.role;

  // ── 網路：線＋同一零件的地腳在板子上相通
  const parent = new Map<string, string>();
  const find = (t: string): string => { let r = t; while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!; return r; };
  const join = (a: string, x: string) => { const p = find(a), q = find(x); if (p !== q) parent.set(p, q); };
  const gndOf = (id: string) => (R.get(id)?.pins ?? []).filter((p) => p.role === 'gnd').map((p) => `${id}.${p.name}`);
  for (const id of R.keys()) { const g = gndOf(id); for (let i = 1; i < g.length; i++) join(g[0], g[i]); }
  for (const [a, x] of doc.wires) join(a, x);
  const nets = new Map<string, string[]>();
  for (const [id, r] of R) for (const p of r.pins) if (p.role !== 'nc') { const t = `${id}.${p.name}`, k = find(t); nets.set(k, [...(nets.get(k) ?? []), t]); }
  const netOf = (t: string) => nets.get(find(t)) ?? [t];

  // ── 每顆零件的電流（A，正值＝從網路流進零件）
  const devPeak = (id: string): number | undefined => peak?.[id];
  const motorAmps = (id: string): Amp => { const p = devPeak(id); return p !== undefined ? [p, false] : [R.get(id)!.s.stallCurrent ?? 0, true]; };
  const mainSupply = (id: string) => { const s = R.get(id)!.pins.filter((p) => p.role === 'supply'); return (s.find((p) => ['VIN', 'V+', '12V', '5V'].includes(p.name)) ?? s[0])?.name; };
  const busy = new Set<string>(), suppliedMemo = new Map<string, Amp>();
  /** 電源腳 s 送出去的電流：網路裡其他腳位抽的總和，有好幾個電源時平分 */
  const supplied = (s: string): Amp => {
    const k = find(s);
    if (suppliedMemo.has(k)) { const [v, e] = suppliedMemo.get(k)!, n = netOf(s).filter((t) => role(t) === 'source').length || 1; return [v / n, e]; }
    if (busy.has(k)) return [0, true];
    busy.add(k);
    let v = 0, e = false;
    for (const t of netOf(s)) if (role(t) !== 'source') { const [a, x] = inject(t); v += a; e ||= x; }
    busy.delete(k);
    suppliedMemo.set(k, [v, e]);
    const n = netOf(s).filter((t) => role(t) === 'source').length || 1;
    return [v / n, e];
  };
  const sourcesOf = (id: string) => R.get(id)!.pins.filter((p) => p.role === 'source').map((p) => `${id}.${p.name}`);
  /** 零件從 pin 這支電源輸入腳抽的電流 */
  const draw = (id: string, pin: string): Amp => {
    const r = R.get(id)!, k = r.type.device, s = r.s, feed = circuit.feeds[id];
    if (pin !== mainSupply(id)) return [H.logic.value, true];
    const p = devPeak(id);
    // 往下游送出的電流，換算到輸入端
    let down = 0, est = false;
    for (const t of sourcesOf(id)) { const [a, x] = supplied(t); down += a; est ||= x; }
    if (k === 'regulator') { const vin = feed?.volts || s.out; down *= s.out / (vin * (s.efficiency || 1)); }
    if (p !== undefined) return [p + down, est];
    let own: number;
    if (k === 'driver') { own = 0; for (const [m, x] of Object.entries(circuit.motors)) if (x.driver === id) { const [a] = motorAmps(m); own += a; } }
    else if (k === 'busServo' || k === 'pwmServo') own = s.stallCurrent ?? 0;
    else if (k === 'engine') own = s.starterCurrent ?? 0;
    else if (k === 'esp32') { const vbat = feed ? feed.batteries.reduce((x, bt) => x + (R.get(bt)?.s.full ?? 0), 0) : 0; own = (s.current ?? H.logic.value) * (feed && vbat ? vbat / feed.volts : 1); }
    else if (k === 'regulator' || k === 'busAdapter') own = 0;
    else if (k === 'gearbox' || k === 'brake') own = s.current ?? H.actuator.value;
    else own = s.current ?? H.logic.value;
    // driver 的馬達若有 peak，那部分不算估計
    const motorsEst = k === 'driver' ? Object.entries(circuit.motors).some(([m, x]) => x.driver === id && motorAmps(m)[1]) : true;
    return [own + down, est || motorsEst];
  };
  /** 地腳：零件送出的電流 − 抽進的電流（電池負極是正值，負載是負值） */
  const groundOf = (id: string): Amp => {
    let v = 0, e = false;
    for (const t of sourcesOf(id)) { const [a, x] = supplied(t); v += a; e ||= x; }
    for (const p of R.get(id)!.pins) if (p.role === 'supply') { const [a, x] = draw(id, p.name); v -= a; e ||= x; }
    return [v, e];
  };
  function inject(t: string): Amp {
    const [id, n] = splitPin(t), p = pinOf(t);
    if (!p) return [0, false];
    if (p.role === 'supply') return draw(id, n);
    if (p.role === 'source') { const [a, e] = supplied(t); return [-a, e]; }
    if (p.role === 'gnd') { const g = gndOf(id); return g[0] === t ? groundOf(id) : [0, false]; } // 整顆零件的回流算在第一支地腳
    return [0, false];
  }

  // ── 電源網路裡每條線的電流：生成樹上，線另一側所有腳位的電流總和
  const treeAmps = new Map<number, Amp>();
  const byNet = new Map<string, number[]>();
  doc.wires.forEach((w, i) => { const k = find(w[0]); byNet.set(k, [...(byNet.get(k) ?? []), i]); });
  for (const [k, list] of byNet) {
    const terms = nets.get(k) ?? [];
    if (!terms.some((t) => POWER.has(role(t) ?? ''))) continue;
    // 同一顆零件的地腳視為同一點
    const node = (t: string) => { const [id] = splitPin(t); return role(t) === 'gnd' ? gndOf(id)[0] : t; };
    const adj = new Map<string, { to: string; wire: number }[]>();
    const link = (a: string, x: string, wire: number) => { adj.set(a, [...(adj.get(a) ?? []), { to: x, wire }]); adj.set(x, [...(adj.get(x) ?? []), { to: a, wire }]); };
    for (const i of list) link(node(doc.wires[i][0]), node(doc.wires[i][1]), i);
    const nodes = [...new Set(terms.map(node))].filter((x) => adj.has(x));
    const J = new Map<string, Amp>(nodes.map((x) => [x, inject(x)]));
    const seen = new Set<string>();
    const sum = (x: string): Amp => {
      seen.add(x);
      let [v, e] = J.get(x) ?? [0, false];
      for (const { to, wire } of adj.get(x) ?? []) {
        if (seen.has(to)) continue;
        const [a, f] = sum(to);
        treeAmps.set(wire, [Math.abs(a), f]);
        v += a; e ||= f;
      }
      return [v, e];
    };
    // 從電源腳開始走；沒有電源就從第一個點
    const roots = [...nodes.filter((x) => role(x) === 'source' || (role(x) === 'gnd' && R.get(splitPin(x)[0])?.type.device === 'battery')), ...nodes];
    for (const r of roots) if (!seen.has(r)) sum(r);
  }

  const wireAmps = (w: Wire, i: number): Amp => {
    const direct = lookup(peak, w);
    if (direct !== undefined) return [direct, false];
    for (const t of w) for (const u of netOf(t)) if (peak?.[u] !== undefined) return [peak[u], false];
    for (const t of w) if (role(t) === 'motor') return motorAmps(splitPin(t)[0]);
    for (const t of w) if (role(t) === 'bridge') { const id = splitPin(t)[0], m = Object.entries(circuit.motors).find(([, x]) => x.driver === id); if (m) return motorAmps(m[0]); }
    return treeAmps.get(i) ?? [H.signal.value, true];
  };
  const wireVolts = (w: Wire): number => {
    const of = (t: string) => {
      const [id] = splitPin(t), r = R.get(id), p = pinOf(t);
      if (!r || !p) return undefined; // 接到不存在的腳位：不中斷，交給接線檢查回報
      if (p.role === 'motor') { const m = circuit.motors[id]; return m ? circuit.feeds[m.driver]?.volts : undefined; }
      if (p.role === 'bridge') return circuit.feeds[id]?.volts;
      if (p.role === 'source') return r.type.device === 'battery' ? r.s.full : p.volts || circuit.feeds[id]?.volts;
      if (p.role === 'supply' || p.role === 'gnd') return circuit.feeds[id]?.volts ?? (r.type.device === 'battery' ? r.s.full : undefined);
      return undefined;
    };
    const v = w.map(of).filter((x): x is number => !!x);
    return v.length ? Math.min(...v) : 3.3;
  };

  // ── 線長
  const world = (t: string): Vec3 | null => { const [id] = splitPin(t), p = pinOf(t), at = P.get(id); return p && at ? apply(at.body, p.pos) : null; };
  const body = (id: string) => riderOf(doc, R, id) ?? rootOf(doc, id).id;
  const lengthOf = (w: Wire, i: number): [number, HarnessRow['lengthFrom']] => {
    const r = opt.routes?.[i];
    if (r?.points && r.points.length > 1) { let s = 0; for (let k = 1; k < r.points.length; k++) s += len(sub(r.points[k], r.points[k - 1])); return [s * H.slackRouted.value, 'route']; }
    const a = world(w[0]), x = world(w[1]), straight = a && x ? len(sub(a, x)) : 0;
    const cross = r ? r.a.body !== r.b.body : body(splitPin(w[0])[0]) !== body(splitPin(w[1])[0]);
    return cross ? [straight * H.slackJoint.value, 'joint'] : [straight * H.slackStraight.value, 'straight'];
  };

  const ambient = doc.env.ambient, given = { ...((doc as Doc & { gauges?: Record<string, number> }).gauges ?? {}), ...(opt.gauges ?? {}) };
  return doc.wires.map((w, i): HarnessRow => {
    const [amps, est] = wireAmps(w, i), [length, lengthFrom] = lengthOf(w, i), volts = wireVolts(w);
    const supplyEnd = w.map(pinOf).find((p): p is Pin & { role: 'supply' } => p?.role === 'supply');
    const judge = (awg: number) => {
      const cap = ampacity(awg).value, t = ambient + H.rise.value * (amps / cap) ** 2;
      const drop = 2 * amps * ohmsAt(awg, t) * length, why: string[] = [];
      if (amps > cap) why.push(`電流 ${amps.toFixed(2)} A 超過 ${awg} AWG 載流量 ${cap} A`);
      if (drop > H.dropFrac.value * volts) why.push(`來回壓降 ${drop.toFixed(3)} V 超過 ${volts.toFixed(1)} V 的 ${H.dropFrac.value * 100}%`);
      if (supplyEnd && volts - drop < supplyEnd.min) why.push(`受電端只剩 ${(volts - drop).toFixed(2)} V，低於最低 ${supplyEnd.min} V`);
      return { awg, drop, why };
    };
    const want = lookup(given, w);
    const pick = want !== undefined && AMPACITY[want] !== undefined ? judge(want) : GAUGES.map(judge).find((x) => !x.why.length) ?? judge(GAUGES[GAUGES.length - 1]);
    const why = [...pick.why];
    if (want !== undefined && AMPACITY[want] === undefined) why.push(`指定的 ${want} AWG 不在載流量表（26–2 AWG），改用自動選的線徑`);
    if (est) why.push('電流是由零件額定值估的，不是模擬量到的峰值');
    return { wire: wireKey(w), gauge: `${pick.awg} AWG`, awg: pick.awg, length, drop: pick.drop, amps, ok: !pick.why.length && !(want !== undefined && AMPACITY[want] === undefined), est, volts, lengthFrom, why };
  });
}
