/** 補上缺的線：只接還沒接的腳位，不動使用者接好的。接完仍由電路檢查把關 */
import type { Doc, Placed, Resolved, ResolvedMap, Wire } from './doc.ts';
import type { DeviceKind, Pin } from './types.ts';

const OUT = [25, 26, 27, 32, 33, 18, 19, 23, 13, 14, 4, 5, 16, 17, 21, 22], IN = [34, 35, 39, 36];
export function autoWire(doc: Doc, R: ResolvedMap, P: Map<string, Placed>): { wires: Wire[]; short: string[] } {
  const wires: Wire[] = [], used = new Set(doc.wires.flat()), short: string[] = [];
  const of = (k: DeviceKind) => [...R.values()].filter((r) => r.type.device === k), pin = (r: Resolved, n: string) => `${r.part.id}.${n}`, free = (t: string) => !used.has(t);
  const join = (a: string, b: string) => { wires.push([a, b]); used.add(a); used.add(b); };
  const far = (a: Resolved, b: Resolved) => { const p = P.get(a.part.id)!.body.pos, q = P.get(b.part.id)!.body.pos; return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
  const near = (a: Resolved, list: readonly Resolved[]) => [...list].sort((x, y) => far(a, x) - far(a, y))[0] as Resolved | undefined;
  const bats = of('battery'), esp = of('esp32')[0], regs = of('regulator'), gnd = (r: Resolved) => r.pins.filter((p) => p.role === 'gnd').map((p) => p.name);
  if (!bats.length) return { wires, short: ['電池'] };
  /** 這塊板子的地已經通到某顆電池的負極了嗎（可能繞過別的板子） */
  const grounded = (r: Resolved) => {
    const seen = new Set([r.part.id]), all = [...doc.wires, ...wires];
    const isGnd = (t: string) => { const [id, n] = t.split('.'), o = R.get(id); return !!o && (gnd(o).includes(n) || (o.type.device === 'battery' && n === '-')); };
    for (const id of seen) for (const [x, y] of all) for (const [p, q] of [[x, y], [y, x]]) if (p.split('.')[0] === id && isGnd(p) && isGnd(q)) seen.add(q.split('.')[0]);
    return bats.some((x) => seen.has(x.part.id));
  };
  const ground = (r: Resolved, name = gnd(r)[0]) => { if (name && !grounded(r)) join(pin(near(r, bats)!, '-'), pin(r, free(pin(r, name)) ? name : gnd(r).find((n) => free(pin(r, n))) ?? name)); };
  // 第二顆以後的電池只共地，不自動並聯或串聯
  bats.slice(1).forEach((b) => { if (free(pin(b, '-'))) join(pin(bats[0], '-'), pin(b, '-')); });
  const five = regs.find((r) => Math.abs(r.s.out - 5) < 0.3);
  for (const r of regs) { if (free(pin(r, 'VIN'))) join(pin(bats[0], '+'), pin(r, 'VIN')); ground(r, 'GND'); }
  if (esp) { if (free(pin(esp, '5V'))) { if (five) join(pin(five, 'VOUT'), pin(esp, '5V')); else short.push('5 V 降壓板'); } ground(esp, 'GND1'); }

  const logic = (r: Resolved, p: Pin) => r.type.device === 'imu' || (r.type.device === 'driver' && p.name === 'VDD') || p.name === 'LV';
  for (const r of R.values()) {
    const k = r.type.device;
    if (!k || ['battery', 'regulator', 'esp32', 'busServo'].includes(k)) continue;
    ground(r);
    for (const p of r.pins) {
      if (p.role !== 'supply' || !free(pin(r, p.name))) continue;
      if (logic(r, p)) { if (esp) join(pin(esp, '3V3'), pin(r, p.name)); continue; }
      const fits = (v: number) => v >= p.min && v <= p.max, bat = bats.find((b) => fits(b.s.full)), reg = regs.find((x) => fits(x.s.out));
      const s = p.name === 'HV' || p.name === 'VCC' ? (reg ? pin(reg, 'VOUT') : null) : bat ? pin(bat, '+') : reg ? pin(reg, 'VOUT') : null;
      if (s) join(s, pin(r, p.name)); else short.push(`${r.part.name}要的 ${p.min}–${p.max} V 電源`);
    }
  }
  // 匯流排伺服一顆接一顆串下去，就近接
  const chain: Resolved[] = of('busAdapter').slice(0, 1), todo = new Set(of('busServo').filter((r) => ['GND', 'V+', 'DATA'].every((n) => free(pin(r, n)))));
  if (todo.size && !chain.length) short.push('匯流排伺服轉接板');
  while (todo.size && chain.length) {
    let best: [Resolved, Resolved] | null = null;
    for (const a of chain) for (const b of todo) if (!best || far(a, b) < far(...best)) best = [a, b];
    const [a, b] = best!, hub = a.type.device === 'busAdapter';
    join(pin(a, hub ? 'SGND' : 'GND'), pin(b, 'GND')); join(pin(a, hub ? 'SV' : 'V+'), pin(b, 'V+')); join(pin(a, 'DATA'), pin(b, 'DATA'));
    chain.push(b); todo.delete(b);
  }
  // 驅動板配最近的馬達
  for (const m of of('dcmotor')) {
    if (!free(pin(m, 'M1')) || !free(pin(m, 'M2'))) continue;
    const d = near(m, of('driver').filter((x) => free(pin(x, 'OUTA')) && free(pin(x, 'OUTB'))));
    if (d) { join(pin(d, 'OUTA'), pin(m, 'M1')); join(pin(d, 'OUTB'), pin(m, 'M2')); } else short.push(`${m.part.name}的驅動板`);
  }
  if (!esp) return { wires, short: [...new Set([...short, 'ESP32'])] };

  // ── 訊號
  const name = (io: number) => esp.pins.find((p) => p.role === 'gpio' && p.io === io)!.name;
  const take = (input: boolean, want: readonly number[] = []) => { const io = [...want, ...(input ? IN : []), ...OUT].find((x) => free(pin(esp, name(x)))); return io === undefined ? null : pin(esp, name(io)); };
  const signal = (t: string, input: boolean, want?: readonly number[]) => { if (!free(t)) return; const g = take(input, want); if (g) join(g, t); else short.push('ESP32 腳位（不夠用）'); };
  for (const r of of('imu')) { signal(pin(r, 'SDA'), false, [21]); signal(pin(r, 'SCL'), false, [22]); }
  for (const r of of('busAdapter')) { signal(pin(r, 'TX'), false, [17]); signal(pin(r, 'RX'), true, [16]); }
  for (const r of of('driver')) for (const n of ['INA', 'INB', 'PWM']) signal(pin(r, n), false);
  const brakes: string[] = [];
  for (const r of R.values()) {
    const k = r.type.device;
    if (!k || ['imu', 'busAdapter', 'driver', 'esp32'].includes(k)) continue;
    if (k === 'gearbox' && r.s.auto > 0) continue;
    for (const p of r.pins) {
      const t = pin(r, p.name);
      if (!free(t)) continue;
      if (k === 'brake' && p.role === 'in') { brakes.push(t); continue; }
      if (p.role === 'in') signal(t, false);
      else if (p.role === 'out' && !p.ref) signal(t, k !== 'switch');
      else if (p.role === 'out') {
        // 5 V 訊號先經過電平轉換板
        const sh = of('shifter').find((s) => [1, 2, 3, 4].some((c) => free(pin(s, `H${c}`)) && free(pin(s, `L${c}`)))), c = sh && [1, 2, 3, 4].find((x) => free(pin(sh, `H${x}`)) && free(pin(sh, `L${x}`)));
        if (sh && c) { join(t, pin(sh, `H${c}`)); signal(pin(sh, `L${c}`), true); } else short.push(`${r.part.name}的電平轉換板`);
      }
    }
  }
  // 全部煞車共用一支腳
  if (brakes.length) { const g = take(false); if (g) brakes.forEach((t) => join(g, t)); else short.push('ESP32 腳位（不夠用）'); }
  return { wires, short: [...new Set(short)] };
}
