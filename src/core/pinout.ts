/** 依目前接線產生程式開頭的腳位設定，接線改了不用自己對照 */
import type { Circuit } from './circuit.ts';
import type { ResolvedMap } from './doc.ts';

export function pinout(c: Circuit, R: ResolvedMap): string {
  const name = (id: string) => R.get(id)!.part.name, body: string[] = [], uses = new Set<string>(), ok = (...p: (number | null | undefined)[]) => p.every((x) => x != null);
  const pin = (n: number | null | undefined, mode = '') => `Pin(${n}${mode})`, add = (...l: string[]) => body.push(...l), use = (...u: string[]) => u.forEach((x) => uses.add(x));
  // 零件 ID 可以有 - 或以數字開頭（例如 2-YAW），Python 變數名不行：換成底線，開頭是數字就加 p_
  const py = (id: string) => { const v = id.replace(/[^A-Za-z0-9_]/g, '_'); return /^[0-9]/.test(v) ? `p_${v}` : v; };
  const made = new Map<number, string>();
  let enc = 0, i2c = 0, cnt = 0;
  for (const [id, w] of Object.entries(c.imus)) { use('Pin', 'I2C'); add(`${py(id)}_i2c = I2C(${i2c++}, scl=${pin(w.scl)}, sda=${pin(w.sda)}, freq=400000)    # ${name(id)}，位址 0x6B`); }
  for (const [id, m] of Object.entries(c.motors)) {
    const d = c.drivers[m.driver], e = c.encoders[id];
    if (d && ok(d.ina, d.inb, d.pwm)) { use('Pin', 'PWM'); const [a, b] = m.sign > 0 ? [d.ina, d.inb] : [d.inb, d.ina]; add(`${py(id)} = (${pin(a, ', Pin.OUT, value=0')}, ${pin(b, ', Pin.OUT, value=0')}, PWM(${pin(d.pwm)}, freq=20000, duty_u16=0))    # ${name(id)}：正轉腳、反轉腳、出力`); }
    if (e && ok(e.a, e.b)) { use('Pin', 'Encoder'); add(`${py(id)}_enc = Encoder(${enc++}, ${pin(e.a, ', Pin.IN')}, ${pin(e.b, ', Pin.IN')}, phases=4)    # 每轉 ${+R.get(id)!.s.cpr.toFixed(2)} 個計數`); }
  }
  c.buses.forEach((b, i) => {
    use('Pin', 'UART');
    add(`bus${i || ''} = Bus(UART(${i + 1}, 1000000, tx=${pin(b.tx)}, rx=${pin(b.rx)}, timeout=5))    # ${name(b.adapter)}`);
    for (const s of b.servos) add(`${py(s).toUpperCase()} = ${R.get(s)!.d.id}    # ${name(s)} 的匯流排 ID`);
  });
  for (const [id, io] of Object.entries(c.io)) for (const [k, p] of Object.entries(io)) {
    if (p == null) continue;
    const dev = R.get(id)!.type.device, label = `# ${name(id)} ${R.get(id)!.pins.find((x) => x.name === k)?.label ?? k}`, v = `${py(id)}_${k.toLowerCase()}`;
    if (made.has(p)) { add(`${v} = ${made.get(p)}    ${label}，同一支腳`); continue; }
    made.set(p, dev === 'switch' ? id : v);
    use('Pin');
    if (k === 'RPM') { use('Counter'); add(`${v} = Counter(${cnt++}, ${pin(p, ', Pin.IN')})    ${label}`); }
    else if (dev === 'switch') add(`${py(id)} = ${pin(p, ', Pin.IN, Pin.PULL_UP')}    ${label}，壓到是 0`);
    else if (dev === 'stepDriver' && k === 'STEP') { use('PWM'); add(`${v} = PWM(${pin(p)}, freq=1000, duty_u16=0)    ${label}：要轉時 ${v}.freq(每秒步數)、${v}.duty_u16(32768)；duty_u16(0) 停`); }
    else if (dev === 'stepDriver') add(`${v} = ${pin(p, `, Pin.OUT, value=${k === 'RST' || k === 'SLP' ? 1 : 0}`)}    ${label}${k === 'DIR' ? '：1 正轉、0 反轉' : k === 'EN' ? '：0 致能、1 關掉輸出' : '：1 運作、0 停'}`);
    else if (dev === 'esc') { use('PWM'); add(`${v} = PWM(${pin(p)}, freq=50, duty_ns=1000000)    ${label}：先送 1000 µs 約 0.3 秒解鎖，之後 1000–2000 µs 是 0–100% 油門`); }
    else if (k === 'IGN' || k === 'START' || k === 'TRIG') add(`${v} = ${pin(p, ', Pin.OUT, value=0')}    ${label}`);
    else if (k === 'ECHO') { use('time_pulse_us'); add(`${v} = ${pin(p, ', Pin.IN')}    ${label}，time_pulse_us(${v}, 1, 30000) / 58 是公分`); }
    else { use('PWM'); add(`${v} = PWM(${pin(p)}, freq=50, duty_ns=${k === 'SIG' ? 1500000 : k === 'SEL' ? 1100000 : 1000000})    ${label}`); }
  }
  if (!body.length) return '';
  return ['# 腳位設定：依接線自動產生', `from machine import ${[...uses].join(', ')}`, ...(c.buses.length ? ['from feetech import Bus'] : []), 'import time', '', ...body, ''].join('\n');
}
