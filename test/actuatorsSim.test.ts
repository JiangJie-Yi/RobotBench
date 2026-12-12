/** 新致動器接進模擬：步進馬達＋驅動器、無刷馬達＋電調，照接線與程式真的轉 */
import { describe, expect, test } from 'vitest';
import loadMujoco from '@mujoco/mujoco';
import { loadMicroPython } from '@micropython/micropython-webassembly-pyscript/micropython.mjs';
import { autoWire } from '../src/core/autowire.ts';
import { analyze } from '../src/core/circuit.ts';
import { placeAll, resolveAll, type Doc, type Wire } from '../src/core/doc.ts';
import { Maker, pose } from '../src/core/maker.ts';
import { runProgram } from '../src/core/run.ts';
import { plan, Sim } from '../src/core/sim.ts';

const mj = await loadMujoco();
function build(add: (m: Maker) => void, wires: Wire[], program: string): Doc {
  const m = new Maker('致動器');
  m.add('table', 'plate', { fixed: true, design: { x: 0.2, y: 0.2, z: 0.02 }, world: pose(0, 0, 0.8) });
  m.add('pwrTable', 'plate', { fixed: true, design: { x: 0.4, y: 0.4, z: 0.02 }, world: pose(0, 2, 0.5) });
  m.add('bat', 'lipo3s', { on: ['pwrTable', 'top'] }); m.add('reg', 'reg5', { on: ['pwrTable', 'top'], world: pose(0.15, 2.1, 0.52) }); m.add('esp', 'esp32', { on: ['pwrTable', 'top'], world: pose(-0.15, 2.1, 0.52) });
  const R = resolveAll(m.doc), a = autoWire(m.doc, R, placeAll(m.doc, R));
  m.doc.wires.push(...a.wires);
  add(m);
  m.doc.wires.push(...wires);
  m.doc.program = program;
  return m.doc;
}
async function run(d: Doc) {
  const s = new Sim(mj, plan(mj, d)), log: string[] = [];
  const err = await runProgram(loadMicroPython, s, d.program, (x) => log.push(x));
  expect(err, log.join('\n')).toBeNull();
  return s;
}

describe('步進馬達＋DRV8825', () => {
  const coil: Wire[] = [['mot.1A', 'drv.1A'], ['mot.1B', 'drv.1B'], ['mot.2A', 'drv.2A'], ['mot.2B', 'drv.2B']];
  // RESET、SLEEP 板上下拉，要接高才會動（Pololu 2133）；EN 板上下拉，可以不接
  const power: Wire[] = [['bat.+', 'drv.VMOT'], ['drv.GND', 'esp.GND1'], ['esp.IO25', 'drv.STEP'], ['esp.IO26', 'drv.DIR'], ['esp.3V3', 'drv.RST'], ['esp.3V3', 'drv.SLP']];
  const parts = (m: Maker) => { m.add('mot', 'nema17x38', { on: ['table', 'top'] }); m.add('drv', 'drv8825', { on: ['pwrTable', 'top'], world: pose(0, 1.85, 0.52), design: { micro: 16, amps: 1.2 } }); };
  const prog = (dir: number) => `from machine import Pin, PWM\nimport time\nd = Pin(26, Pin.OUT, value=${dir})\ns = PWM(Pin(25), freq=400, duty_u16=32768)\ntime.sleep(1)\ns.deinit()\n`;
  test('接線檢查認得：馬達連到驅動器，STEP、DIR 連到 ESP32', () => {
    const d = build(parts, [...coil, ...power], prog(1)), a = analyze(d, resolveAll(d));
    expect(a.issues.map((i) => i.text)).toEqual([]);
    expect(a.circuit.steppers.mot).toEqual({ driver: 'drv', sign: 1 });
    expect(a.circuit.io.drv).toMatchObject({ STEP: 25, DIR: 26 });
  });
  test('每秒 400 個脈衝、1/16 細分：一秒轉 400 ÷ 3200 圈 = 45°，不失步', async () => {
    const s = await run(build(parts, [...coil, ...power], prog(1)));
    expect(s.jointAngle('mot')).toBeCloseTo(Math.PI / 4, 1);
    expect(Math.abs(s.value('mot.lost'))).toBeLessThan(0.5);
  });
  test('DIR 拉低就反轉；一組線圈對調也反轉', async () => {
    expect((await run(build(parts, [...coil, ...power], prog(0)))).jointAngle('mot')).toBeCloseTo(-Math.PI / 4, 1);
    const swapped: Wire[] = [['mot.1A', 'drv.1B'], ['mot.1B', 'drv.1A'], ['mot.2A', 'drv.2A'], ['mot.2B', 'drv.2B']];
    expect((await run(build(parts, [...swapped, ...power], prog(1)))).jointAngle('mot')).toBeCloseTo(-Math.PI / 4, 1);
  });
  test('RESET、SLEEP 沒接高：接線檢查提醒，馬達不動（實物也不會動）', async () => {
    const d = build(parts, [...coil, ...power.slice(0, 4)], prog(1));
    const texts = analyze(d, resolveAll(d)).issues.map((i) => i.text).join('\n');
    expect(texts).toMatch(/RESET.*低電位/); expect(texts).toMatch(/SLEEP.*低電位/);
    expect(Math.abs((await run(d)).jointAngle('mot'))).toBeLessThan(0.01);
  });
  test('少接一條線圈：接線檢查要提醒', () => {
    const d = build(parts, [...coil.slice(0, 3), ...power], prog(1));
    expect(analyze(d, resolveAll(d)).issues.some((i) => i.text.includes('四條線'))).toBe(true);
  });
});

describe('無刷馬達＋航模電調', () => {
  const phase: Wire[] = [['mot.A', 'esc.A'], ['mot.B', 'esc.B'], ['mot.C', 'esc.C']];
  const power: Wire[] = [['bat.+', 'esc.V+'], ['esc.GND', 'esp.GND1'], ['esp.IO25', 'esc.SIG']];
  const parts = (m: Maker) => { m.add('mot', 'mn3110', { on: ['table', 'top'] }); m.add('esc', 'xrotor40', { on: ['pwrTable', 'top'], world: pose(0, 1.85, 0.52) }); };
  const us = (x: number) => Math.round((x / 20000) * 65535);
  const prog = (arm: boolean) => `from machine import Pin, PWM\nimport time\np = PWM(Pin(25), freq=50, duty_u16=${us(arm ? 1000 : 1300)})\ntime.sleep(0.5)\np.duty_u16(${us(1300)})\ntime.sleep(1)\n`;
  test('先送 1000 µs 解鎖，再給 30% 油門：空載轉速接近 KV × 電壓 × 油門', async () => {
    const s = await run(build(parts, [...phase, ...power], prog(true)));
    const rpm = Math.abs(s.value('mot.w')), v = 11.1; // 3S 標稱
    expect(rpm).toBeGreaterThan(700 * v * 0.3 * 0.7);
    expect(rpm).toBeLessThan(700 * 12.6 * 0.3 * 1.05);
  });
  test('沒有先送低油門解鎖：電調不轉（BLHeli 解鎖程序）', async () => {
    const s = await run(build(parts, [...phase, ...power], prog(false)));
    expect(Math.abs(s.value('mot.w'))).toBeLessThan(50);
  });
  test('換兩條相線就反轉', async () => {
    const a = await run(build(parts, [...phase, ...power], prog(true)));
    const b = await run(build(parts, [['mot.A', 'esc.B'], ['mot.B', 'esc.A'], ['mot.C', 'esc.C'], ...power], prog(true)));
    expect(Math.sign(a.value('mot.w'))).toBe(-Math.sign(b.value('mot.w')));
  });
});
