import { describe, expect, test } from 'vitest';
import loadMujoco from '@mujoco/mujoco';
import { loadMicroPython } from '@micropython/micropython-webassembly-pyscript/micropython.mjs';
import { autoWire } from '../src/core/autowire.ts';
import { designChecks, interference } from '../src/core/checks.ts';
import { analyze } from '../src/core/circuit.ts';
import { G } from '../src/core/compile.ts';
import { framePose, massOf, partById, placeAll, resolveAll, type Doc } from '../src/core/doc.ts';
import { jointBetween, neighbours } from '../src/core/edit.ts';
import { Maker, pose } from '../src/core/maker.ts';
import { runProgram, SimStop } from '../src/core/run.ts';
import { plan, Sim } from '../src/core/sim.ts';
import { Heat } from '../src/core/thermal.ts';

const mj = await loadMujoco(), zero = (...k: string[]) => Object.fromEntries(k.map((x) => [x, { value: 0, grade: 'D' as const, source: '測試', date: '2026-12-11' }]));
const set = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, value]) => [k, { value, grade: 'D' as const, source: '測試', date: '2026-12-11' }]));
const bench = (name: string) => { const m = new Maker(name); m.add('table', 'plate', { fixed: true, design: { x: 0.2, y: 0.2, z: 0.02 }, world: pose(0, 0, 0.8) }); return m; };
const sim = (d: Doc) => new Sim(mj, plan(mj, d));
/** 在桌上放好電池、降壓板、ESP32，自動接線 */
function powered(m: Maker, program: string, battery = 'lipo3s') {
  m.add('pwrTable', 'plate', { fixed: true, design: { x: 0.4, y: 0.4, z: 0.02 }, world: pose(0, 2, 0.5) });
  m.add('bat', battery, { on: ['pwrTable', 'top'] }); m.add('reg', 'reg5', { on: ['pwrTable', 'top'], local: undefined, world: pose(0.15, 2.1, 0.52) }); m.add('esp', 'esp32', { on: ['pwrTable', 'top'], world: pose(-0.15, 2.1, 0.52) });
  return (extra?: () => void) => { extra?.(); const R = resolveAll(m.doc), a = autoWire(m.doc, R, placeAll(m.doc, R)); expect(a.short).toEqual([]); m.doc.wires.push(...a.wires); m.doc.program = program; return m.doc; };
}
/** 把輸出軸鎖住（堵轉）：每一步把馬達關節的角速度歸零 */
function hold(s: Sim) { (s.data.qvel as Float64Array)[s.model.jnt_dofadr[jointOf(s, 'mot')]] = 0; }
const jointOf = (s: Sim, id: string) => mj.mj_name2id(s.model, 3, `j_${id}`);
async function run(d: Doc, each?: (s: Sim) => void) { const s = sim(d), log: string[] = []; if (each) s.onStep = () => each(s); const err = await runProgram(loadMicroPython, s, d.program, (x) => log.push(x)); expect(err).toBeNull(); return { s, log }; }

describe('機構對照解析解', () => {
  test('複擺週期等於 2π√(I/mgd)', () => {
    const m = bench('擺'); m.add('b', 'bearing', { on: ['table', 'front'], over: zero('friction', 'damping') });
    const c = m.frame({ part: 'b', frame: 'shaft' });
    m.add('rod', 'plate', { on: ['b', 'shaft'], design: { x: 0.01, y: 0.02, z: 0.3 }, world: pose(c.pos[0] + 0.02, 0, c.pos[2] - 0.14) });
    const d = { ...m.doc, pose: { b: 0.05 } }, R = resolveAll(d), p = massOf(d, R, placeAll(d, R, {}), ['rod']), r = c.pos[2] - p.com[2];
    const s = sim(d), zc: number[] = []; let last = s.jointAngle('b');
    const I = (p.mass * (0.02 ** 2 + 0.3 ** 2)) / 12 + p.mass * r * r, T = 2 * Math.PI * Math.sqrt(I / (p.mass * G * r));
    s.onStep = () => { const q = s.jointAngle('b'); if (last > 0 && q <= 0) zc.push(s.timeUs / 1e6 - (0.0005 * -q) / (last - q)); last = q; };
    s.advance(5e6);
    expect(zc.length).toBeGreaterThan(3);
    expect(Math.abs((zc.at(-1)! - zc[0]) / (zc.length - 1) / T - 1)).toBeLessThan(0.003);
    s.dispose();
  });
  test('彈簧滑軌下沉量等於 mg/k', () => {
    const m = bench('彈簧'); m.add('s', 'slider', { on: ['table', 'top'], design: { lo: -0.05, hi: 0.05, out: 0.08 }, over: set({ stiffness: 800, rest: 0, damping: 20, friction: 0 }) });
    m.add('w', 'plate', { on: ['s', 'rod'], design: { x: 0.08, y: 0.08, z: 0.04 }, material: 'steel' });
    const R = resolveAll(m.doc), s = sim(m.doc), moving = s.compiled.bodies.find((b) => b.jointOf === 's')!.props.mass;
    expect(moving).toBeGreaterThan(R.get('w')!.mass * 0.999);
    s.advance(4e6);
    expect(s.jointAngle('s')).toBeCloseTo((-moving * G) / 800, 5);
    s.dispose();
  });
  test.each([[false, -0.5], [true, 0.5]])('齒輪（皮帶 %s）轉速比等於齒數比', (belt, k) => {
    const m = bench('齒輪'), gap = belt ? 0.1 : 0.03;
    m.add('a', 'bearing', { on: ['table', 'top'], world: pose(0, 0, 0.81), over: zero('friction', 'damping') }); m.add('b', 'bearing', { on: ['table', 'top'], world: pose(gap, 0, 0.81), over: zero('friction', 'damping') });
    if (belt) { m.add('ga', 'pulley', { on: ['a', 'shaft'], design: { teeth: 20 } }); m.add('gb', 'pulley', { on: ['b', 'shaft'], design: { teeth: 40 } }); } else { m.add('ga', 'gear', { on: ['a', 'shaft'], design: { teeth: 20, module: 0.001 } }); m.add('gb', 'gear', { on: ['b', 'shaft'], design: { teeth: 40, module: 0.001 } }); }
    m.link({ kind: 'gear', a: 'ga', b: 'gb', belt });
    const s = sim(m.doc); s.data.qvel[0] = 10; s.advance(5e5);
    expect(Math.abs(s.jointSpeed('a'))).toBeGreaterThan(1);
    expect(s.jointSpeed('b') / s.jointSpeed('a')).toBeCloseTo(k, 3);
    s.dispose();
  });
  test('平行四連桿封閉後接點一直重合，兩支曲柄角度相同', () => {
    const m = bench('四連桿'), L = 0.12, W = 0.1, at = (id: string, y: number) => m.add(id, 'bearing', { on: ['table', 'front'], world: { ...m.frame({ part: 'table', frame: 'front' }), pos: [0.1, y, 0.8] }, over: zero('friction', 'damping') });
    at('a', 0); at('b', W);
    const z = m.frame({ part: 'a', frame: 'shaft' });
    m.add('ca', 'plate', { on: ['a', 'shaft'], design: { x: 0.004, y: 0.01, z: L }, world: pose(z.pos[0] + 0.004, 0, 0.8 - L / 2) });
    m.add('cb', 'plate', { on: ['b', 'shaft'], design: { x: 0.004, y: 0.01, z: L }, world: pose(z.pos[0] + 0.004, W, 0.8 - L / 2) });
    const f = m.frame({ part: 'ca', frame: 'front' }), g = m.frame({ part: 'cb', frame: 'front' });
    m.add('j', 'bearing', { on: ['ca', 'front'], design: { r: 0.004, h: 0.006, shaft: 0.002, out: 0.002 }, world: { pos: [f.pos[0], 0, 0.8 - L + 0.005], rot: f.rot }, over: zero('friction', 'damping') });
    const e = m.frame({ part: 'j', frame: 'shaft' });
    m.add('bar', 'plate', { on: ['j', 'shaft'], design: { x: 0.004, y: W, z: 0.01 }, world: pose(e.pos[0] + 0.002, W / 2, e.pos[2]) });
    m.add('tip', 'ball', { on: ['cb', 'front'], design: { r: 0.002, h: 0 }, world: pose(g.pos[0] + 0.002, W, e.pos[2]) });
    m.add('eye', 'ball', { on: ['bar', 'back'], design: { r: 0.002, h: 0 }, world: pose(g.pos[0] + 0.002, W, e.pos[2]) });
    m.link({ kind: 'pin', a: { part: 'tip', frame: 'center' }, b: { part: 'eye', frame: 'center' }, weld: false });
    m.doc.allow.push(['tip', 'eye']);
    const s = sim({ ...m.doc, pose: { a: 0.6, b: 0.6, j: -0.6 } }); let worst = 0, low = 1;
    const gapNow = () => { const R = s.R, P = placeAll(m.doc, R, { a: s.jointAngle('a'), b: s.jointAngle('b'), j: s.jointAngle('j') }), p = framePose(R.get('tip')!, P.get('tip')!, 'center').pos, q = framePose(R.get('eye')!, P.get('eye')!, 'center').pos; return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
    s.onStep = () => { if (Math.round(s.timeUs) % 10000 === 0) { worst = Math.max(worst, gapNow(), Math.abs(s.jointAngle('a') - s.jointAngle('b')) * L); low = Math.min(low, s.jointAngle('a')); } };
    s.advance(2e6);
    expect(low).toBeLessThan(-0.3); // 真的有擺過去
    expect(worst).toBeLessThan(0.0005);
    s.dispose();
  });
  test('放開的零件照自由落體掉下來，停在地上不陷進去', () => {
    const m = new Maker('落體'); m.add('p', 'plate', { design: { x: 0.1, y: 0.1, z: 0.04 }, world: pose(0, 0, 0.52) });
    const s = sim(m.doc); s.advance(2e5); expect(s.data.qpos[2]).toBeCloseTo(0.52 - (G * 0.2 * 0.2005) / 2, 5);
    s.advance(2e6); expect(Math.abs(s.data.qpos[2] - 0.02)).toBeLessThan(0.0003); s.dispose();
  });
});

describe('電子零件', () => {
  test('伺服和 ESP32 共用小降壓板：設計檢查先警告，執行時真的掉電', async () => {
    const m = bench('掉電'); m.add('sv', 'fs5115', { on: ['table', 'top'] });
    const d = powered(m, '')(), R = resolveAll(d), a = analyze(d, R), s = sim(d);
    expect(designChecks(d, R, placeAll(d, R), a).some((f) => f.parts.includes('reg') && /堵轉/.test(f.text))).toBe(true);
    expect(await runProgram(loadMicroPython, s, `from machine import Pin, PWM
import time
p = PWM(Pin(${a.circuit.io.sv.SIG}), freq=50, duty_ns=1500000)
time.sleep(1)
p.duty_ns(1800000)
time.sleep(2)`, () => {})).toMatch(/重新開機/);
    s.dispose();
  });
  test('直流馬達全速空轉接近規格書的轉速（依電池電壓換算）', async () => {
    const m = bench('馬達'); m.add('mot', 'motor25', { on: ['table', 'top'] }); m.add('drv', 'driver', { on: ['table', 'top'], world: pose(0.07, 0.07, 0.811) }); m.add('sh', 'shifter', { on: ['table', 'top'], world: pose(-0.07, 0.07, 0.811) });
    const d = powered(m, '')(), c = plan(mj, d).circuit.drivers.drv;
    const { s } = await run({ ...d, program: `from machine import Pin, PWM\nimport time\nPin(${c.ina}, Pin.OUT, value=1)\nPin(${c.inb}, Pin.OUT, value=0)\nPWM(Pin(${c.pwm}), freq=20000, duty_u16=65535)\ntime.sleep(2)` });
    const p = s.R.get('mot')!.s;
    expect(Math.abs(Math.abs(s.jointSpeed('mot')) / ((p.noLoadSpeed * s.value('bat.v')) / p.volts) - 1)).toBeLessThan(0.03);
    expect(Math.abs(s.value('mot.i'))).toBeLessThan(p.noLoadCurrent * 1.3);
    s.dispose();
  });
  test('PWM 伺服照脈寬轉到角度', async () => {
    const m = bench('伺服'); m.add('sv', 'fs5115', { on: ['table', 'top'] });
    // 伺服的起動電流會把 ESP32 用的小降壓板拉到掉電，所以另外供電
    const d = powered(m, '')(() => { m.add('big', 'regulator', { on: ['table', 'top'], world: pose(0.06, 0.06, 0.82), over: set({ maxCurrent: 10 }) }); m.wire(['big.VOUT', 'sv.V+'], ['big.GND', 'sv.GND']); }), io = plan(mj, d).circuit.io.sv.SIG;
    const { s } = await run({ ...d, program: `from machine import Pin, PWM\nimport time\np = PWM(Pin(${io}), freq=50, duty_ns=1500000)\ntime.sleep(1)\np.duty_ns(1800000)\ntime.sleep(2)` });
    expect(Math.abs(Math.abs(s.jointAngle('sv')) - 300 / s.R.get('sv')!.s.usPerRad)).toBeLessThan(0.03); s.dispose();
  });
  test('匯流排伺服：沒有的 ID 不回應，有的會到位並回報角度', async () => {
    const m = bench('匯流排'); m.add('sv', 'sts3215', { on: ['table', 'top'], design: { id: 7 } }); m.add('ad', 'busAdapter', { on: ['table', 'top'], world: pose(0.06, 0.06, 0.812) });
    const d = powered(m, '')(), b = plan(mj, d).circuit.buses[0];
    const { s, log } = await run({ ...d, program: `from machine import UART, Pin\nfrom feetech import Bus\nimport time\nbus = Bus(UART(1, 1000000, tx=Pin(${b.tx}), rx=Pin(${b.rx}), timeout=5))\nprint(bus.ping(3), bus.ping(7))\nbus.torque(7, True)\nbus.move_all({7: 0.8}, 0, 0)\ntime.sleep(2)\nprint('%.2f' % bus.angle(7))` });
    expect(log[0].split(' ').map((x) => !!x && x !== 'False' && x !== 'None' && x !== '0')).toEqual([false, true]);
    expect(s.jointAngle('sv')).toBeCloseTo(0.8, 1); expect(Number(log[1])).toBeCloseTo(s.jointAngle('sv'), 1); s.dispose();
  });
  test('超音波量到牆的距離；前面沒東西就逾時', async () => {
    const go = async (wall: boolean) => {
      const m = bench('超音波'); m.add('so', 'sonar', { on: ['table', 'front'] }); m.add('sh', 'shifter', { on: ['table', 'top'], world: pose(0, 0, 0.811) });
      if (wall) m.add('wall', 'plate', { fixed: true, design: { x: 0.02, y: 1, z: 1 }, world: pose(0.75, 0, 0.8) });
      const d = powered(m, '')(), io = plan(mj, d).circuit.io.so;
      const r = await run({ ...d, program: `from machine import Pin, time_pulse_us\nimport time\nt = Pin(${io.TRIG}, Pin.OUT, value=0)\ne = Pin(${io.ECHO}, Pin.IN)\nt.value(1)\ntime.sleep_us(10)\nt.value(0)\nprint(time_pulse_us(e, 1, 30000))` });
      r.s.dispose(); return Number(r.log[0]);
    };
    const us = await go(true); // 牆面 0.74 m，板子前緣 0.1 m，換能器表面再突出約 1.5 cm
    expect(Math.abs(us / 5800 - 0.625)).toBeLessThan(0.015);
    expect(await go(false)).toBeLessThan(0);
  });
  test('接觸開關壓到才會拉低', async () => {
    const go = async (load: boolean) => {
      const m = bench('開關'); m.add('sw', 'contact', { on: ['table', 'top'], design: { x: 0.02, y: 0.02 } });
      if (load) m.add('w', 'plate', { design: { x: 0.04, y: 0.04, z: 0.02 }, material: 'steel', world: pose(0, 0, m.frame({ part: 'sw', frame: 'top' }).pos[2] + 0.011) });
      const d = powered(m, '')(), io = plan(mj, d).circuit.io.sw.NO;
      const r = await run({ ...d, program: `from machine import Pin\nimport time\ns = Pin(${io}, Pin.IN, Pin.PULL_UP)\ntime.sleep_ms(500)\nprint(s.value())` }); r.s.dispose(); return r.log[0];
    };
    expect([await go(false), await go(true)]).toEqual(['1', '0']);
  });
  test('語法錯誤會回報行號，時間由模擬推進', async () => {
    const d = powered(bench('x'), '')(), a = sim(d);
    expect(await runProgram(loadMicroPython, a, 'x = 1\nif x\n  pass', () => {})).toMatch(/line 2/); a.dispose();
    const r = await run({ ...d, program: 'import time\na = time.ticks_ms()\ntime.sleep(3)\nprint(time.ticks_diff(time.ticks_ms(), a))' });
    expect(Math.abs(Number(r.log[0]) - 3000)).toBeLessThan(3); r.s.dispose();
  });
}, 60000);

describe('溫度', () => {
  test('單一節點：穩態等於環境 + 功率 × 熱阻，一個時間常數到 63.2%', () => {
    const h = Heat.of('x', 'board', { rth: 20, tau: 30, tshut: 150 }, 25);
    for (let t = 0; t < 30; t += 0.001) h.step(2, 0.001);
    expect((h.th - 25) / 40).toBeCloseTo(1 - Math.exp(-1), 3);
    expect(h.steady().temp).toBeCloseTo(65, 9);
  });
  test('兩段熱阻：穩態溫度與到上限的時間和逐步積分一致', () => {
    const s = { rwh: 5, rha: 16, tauW: 12, tauH: 420, tmax: 100 }, a = Heat.of('m', 'winding', s, 25);
    a.step(5, 0.001); const est = a.steady(), b = Heat.of('m', 'winding', s, 25);
    expect(est.temp).toBeCloseTo(25 + 5 * 21, 6);
    let t = 0; while (b.tw < 100) { b.step(5, 0.01); t += 0.01; }
    expect(Math.abs(est.toLimit! / t - 1)).toBeLessThan(0.02);
  });
  test('堵轉的直流馬達幾秒內燒壞；銅線變熱後電流跟著下降', async () => {
    const m = bench('堵轉'); m.add('mot', 'motor25', { on: ['table', 'top'] }); m.add('drv', 'driver', { on: ['table', 'top'], world: pose(0.07, 0.07, 0.811) }); m.add('sh', 'shifter', { on: ['table', 'top'], world: pose(-0.07, 0.07, 0.811) });
    m.add('arm', 'plate', { on: ['mot', 'shaft'], design: { x: 0.01, y: 0.01, z: 0.06 } });
    const d = powered(m, '')(), c = plan(mj, d).circuit.drivers.drv;
    const s = sim(d);
    const amps: number[] = [];
    s.onStep = () => { hold(s); if (Math.round(s.timeUs) % 500000 === 0) amps.push(Math.abs(s.value('mot.i'))); if (s.timeUs > 20e6) throw new SimStop(); };
    expect(await runProgram(loadMicroPython, s, `from machine import Pin, PWM\nimport time\nPin(${c.ina}, Pin.OUT, value=1)\nPin(${c.inb}, Pin.OUT, value=0)\nPWM(Pin(${c.pwm}), freq=20000, duty_u16=65535)\ntime.sleep(30)`, () => {})).toBeNull();
    const bad = s.notes.find((n) => n.damage)!;
    expect(bad.text).toMatch(/25D.*繞組.*會燒壞/); expect(bad.t).toBeLessThan(15);
    // 銅線變熱，電阻變大，堵轉電流跟著下降
    const hot = s.heatStats().find((h) => h.id === 'mot')!;
    expect(amps.at(-1)! / amps[1]).toBeLessThan(0.85);
    expect(hot.peak).toBeGreaterThan(100);
    s.dispose();
  });
  test('驅動板過熱就關掉輸出，冷到恢復溫度再接上', async () => {
    const m = bench('驅動板'); m.add('mot', 'motor37x50', { on: ['table', 'top'] }); m.add('drv', 'driver', { on: ['table', 'top'], world: pose(0.07, 0.07, 0.811), over: set({ rth: 400, tau: 2 }) }); m.add('sh', 'shifter', { on: ['table', 'top'], world: pose(-0.07, 0.07, 0.811) });
    m.add('arm', 'plate', { on: ['mot', 'shaft'], design: { x: 0.01, y: 0.01, z: 0.06 } });
    const d = powered(m, '', 'np7')(), c = plan(mj, d).circuit.drivers.drv;
    const s = sim(d);
    let off = 0, back = false;
    s.onStep = () => { hold(s); const i = Math.abs(s.value('mot.i')); if (s.notes.length && i === 0) off++; if (off > 100 && i > 1) back = true; if (s.timeUs > 20e6) throw new SimStop(); };
    expect(await runProgram(loadMicroPython, s, `from machine import Pin, PWM\nimport time\nPin(${c.ina}, Pin.OUT, value=1)\nPin(${c.inb}, Pin.OUT, value=0)\nPWM(Pin(${c.pwm}), freq=20000, duty_u16=65535)\ntime.sleep(30)`, () => {})).toBeNull();
    expect(s.notes[0].text).toMatch(/過熱保護關閉輸出/); expect(s.notes[0].damage).toBe(false);
    expect(off).toBeGreaterThan(100); expect(back).toBe(true);
    s.dispose();
  });
  test('STS3215 頂住不動會升溫，到 70 °C 自己關扭力，讀得到溫度與狀態', async () => {
    const m = bench('伺服過熱'); m.add('sv', 'sts3215', { on: ['table', 'top'], design: { id: 1, lo: -0.05, hi: 0.05 } }); m.add('ad', 'busAdapter', { on: ['table', 'top'], world: pose(0.06, 0.06, 0.812) });
    const d = powered(m, '')(), b = plan(mj, d).circuit.buses[0];
    const { s, log } = await run({ ...d, program: `from machine import UART, Pin\nfrom feetech import Bus\nimport time\nbus = Bus(UART(1, 1000000, tx=Pin(${b.tx}), rx=Pin(${b.rx}), timeout=5))\nbus.limit(1, 0.75)                 # 低於原廠 80% 過載保護的門檻\nbus.torque(1, True)\nbus.move(1, 1.5)\nfor k in range(40):\n    time.sleep(5)\n    if bus.read_mem(1, 65, 1)[0] & 4:\n        break\nprint(bus.temperature(1), bus.read_mem(1, 40, 1)[0], k)` });
    const [temp, torque, k] = log.at(-1)!.split(' ').map(Number);
    expect(temp).toBeGreaterThanOrEqual(70); expect(torque).toBe(0); expect(k).toBeLessThan(39);
    expect(s.notes[0].text).toMatch(/過熱保護關掉扭力/);
    expect(Math.abs(s.value('sv.i'))).toBeLessThan(0.05);
    s.dispose();
  }, 60000);
  test('環境溫度越高，穩態溫度一樣高出那麼多', () => {
    const a = Heat.of('x', 'cell', { rth: 7.5, cth: 170, tmax: 60 }, 25), b = Heat.of('x', 'cell', { rth: 7.5, cth: 170, tmax: 60 }, 40);
    a.step(3, 0.001); b.step(3, 0.001);
    expect(b.steady().temp - a.steady().temp).toBeCloseTo(15, 9);
  });
}, 120000);

describe('任兩個零件之間的關節', () => {
  const arm = () => { const m = bench('擺'); m.add('arm', 'plate', { design: { x: 0.1, y: 0.01, z: 0.01 }, world: pose(0.15, 0, 0.81) }); return m.doc; };
  test('加鉸鏈後，橫放的板會繞接觸邊往下擺；世界位置不變、不算重疊', () => {
    const d0 = arm(), r = jointBetween(d0, 'arm', 'table', 'hinge', [0, 1, 0]);
    if ('error' in r) throw new Error(r.error);
    const d = r.doc, R = resolveAll(d), P = placeAll(d, R);
    expect(P.get('arm')!.body.pos.map((v) => +v.toFixed(9) + 0)).toEqual([0.15, 0, 0.81]);
    expect(interference(mj, d).filter((c) => !d.allow.some((a) => a.includes(c.a) && a.includes(c.b)))).toEqual([]);
    const s = sim(d); s.advance(300000);
    expect(Math.abs(s.jointAngle(r.id))).toBeGreaterThan(0.3);
    s.dispose();
  });
  test('自訂伺服當關節：可以接線、用脈寬控制', () => {
    const r = jointBetween(arm(), 'arm', 'table', 'servo', [0, 1, 0]);
    if ('error' in r) throw new Error(r.error);
    expect(partById(r.doc, r.id)!.type).toBe('servo');
    expect(resolveAll(r.doc).get(r.id)!.pins.some((p) => p.name === 'SIG')).toBe(true);
  });
  test('不能把父零件接到自己的子零件上', () => {
    const m = bench('樹'); m.add('a', 'plate', { on: ['table', 'top'], design: { x: 0.05, y: 0.05, z: 0.01 } });
    expect(jointBetween(m.doc, 'table', 'a', 'hinge', [0, 0, 1])).toHaveProperty('error');
  });
  test('找出碰到的零件', () => { expect(neighbours(arm(), 'arm')).toEqual(['table']); });
});

describe('推一下指定的零件', () => {
  test('推桌上的木塊：往前推會往前、往上推會離開桌面', () => {
    const m = bench('推木塊');
    m.add('blk', 'plate', { design: { x: 0.04, y: 0.04, z: 0.04 }, world: pose(0, 0, 0.83) });
    const s = sim(m.doc), body = mj.mj_name2id(s.model, 1, s.compiled.where.get('blk')!.body), x = () => (s.data.xpos as Float64Array)[body * 3];
    s.advance(0.3e6);
    const x0 = x();
    s.push(1, 0, 0.1, body);
    s.advance(0.4e6);
    expect(x() - x0).toBeGreaterThan(0.001);
    expect(x() - x0).toBeLessThan(0.08);
    // 往上推：力大於重量就會離開桌面
    const z = () => (s.data.xpos as Float64Array)[body * 3 + 2], z0 = z(), w = massOf(m.doc, resolveAll(m.doc), placeAll(m.doc, resolveAll(m.doc)), ['blk']).mass * G;
    s.push(w * 3, 0, 0.1, body, 1);
    s.advance(0.05e6);
    expect(z()).toBeGreaterThan(z0 + 0.001);
  });
});
