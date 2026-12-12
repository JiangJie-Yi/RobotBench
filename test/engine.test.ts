import { describe, expect, test } from 'vitest';
import loadMujoco from '@mujoco/mujoco';
import { CURVES } from '../src/core/engine.ts';
import { Maker, pose } from '../src/core/maker.ts';
import { plan, Sim } from '../src/core/sim.ts';
import { runProgram, SimStop } from '../src/core/run.ts';
import { loadMicroPython } from '@micropython/micropython-webassembly-pyscript/micropython.mjs';
import { vehicleDoc } from '../src/examples/vehicle.ts';
const mj = await loadMujoco(), RPM = Math.PI / 30;

describe('引擎曲線對照公開資料', () => {
  const kw = (id: string, rpm: number) => (CURVES[id].full(rpm * RPM) * rpm * RPM) / 1000;
  test('2.5 L：4800 rpm 約 249 N·m、6600 rpm 約 151 kW', () => {
    expect(Math.abs(CURVES.toyota25.full(4800 * RPM) / 249 - 1)).toBeLessThan(0.02);
    expect(Math.abs(kw('toyota25', 6600) / 151 - 1)).toBeLessThan(0.03);
  });
  test('GX200：3600 rpm 約 4.1 kW、2500 rpm 12.4 N·m、額定油耗 1.7 L/h', () => {
    expect(Math.abs(kw('gx200', 3600) / 4.1 - 1)).toBeLessThan(0.02);
    expect(CURVES.gx200.full(2500 * RPM)).toBeCloseTo(12.4, 2);
    const w = 3600 * RPM;
    expect((CURVES.gx200.fuel(w, 3700 / w) * 3600) / 740.1).toBeCloseTo(1.7, 6);
  });
});

function bench() {
  const m = new Maker('引擎台架');
  m.add('table', 'plate', { fixed: true, material: 'steel', design: { x: 0.6, y: 0.6, z: 0.05 }, world: pose(0, 0, 0.5) });
  m.add('eng', 'gx200', { on: ['table', 'top'] });
  m.add('bat', 'np7', { on: ['table', 'top'], world: pose(0.2, 0.25, 0.525) });
  m.add('reg', 'reg5', { on: ['table', 'top'], world: pose(-0.2, 0.25, 0.525) });
  m.add('esp', 'esp32', { on: ['table', 'top'], world: pose(-0.1, 0.25, 0.525) });
  m.wire(['bat.+', 'reg.VIN'], ['bat.-', 'reg.GND'], ['reg.VOUT', 'esp.5V'], ['reg.GND', 'esp.GND1'], ['bat.+', 'eng.12V'], ['bat.-', 'eng.GND'], ['esp.IO25', 'eng.THR'], ['esp.IO26', 'eng.IGN'], ['esp.IO27', 'eng.START'], ['eng.RPM', 'esp.IO34']);
  m.doc.program = `
from machine import Pin, PWM
import time
t = PWM(Pin(25), freq=100, duty_ns=1000000)
Pin(26, Pin.OUT, value=1)
s = Pin(27, Pin.OUT, value=1)
time.sleep_ms(800)
s.off()
time.sleep(4)
print('idle')
t.duty_ns(2000000)
time.sleep(6)
`;
  return m.doc;
}
describe('引擎台架', () => {
  test('發動、怠速穩定，踩油門的角加速度等於曲線扭力除以慣量，並受調速器限制', async () => {
    const sim = new Sim(mj, plan(mj, bench())), I = sim.R.get('eng')!.s.inertia + 1e-9;
    let idle = 0, last = 0; const bad: number[] = []; let n = 0;
    sim.onStep = () => {
      const w = sim.jointSpeed('eng'), a = (w - last) / 0.0005; last = w;
      // 轉速在原廠曲線範圍內時比對：油門比例 ×（淨扭力＋阻力）− 阻力
      const k = sim.value('eng.intake') / 100, c = CURVES.gx200;
      if (idle && k > 0.5 && w > 2000 * RPM && w < 3500 * RPM) { n++; bad.push(Math.abs((a * I) / (k * (c.full(w) + c.drag(w)) - c.drag(w)) - 1)); }
      if (sim.timeUs >= 11e6) throw new SimStop();
    };
    const err = await runProgram(loadMicroPython, sim, sim.planned.doc.program, () => { idle = sim.value('eng.w'); });
    expect(err).toBeNull();
    expect(Math.abs(idle / 1400 - 1)).toBeLessThan(0.03);
    expect(n).toBeGreaterThan(20);
    expect(Math.max(...bad)).toBeLessThan(0.02);
    expect(sim.value('eng.w')).toBeGreaterThan(3600); expect(sim.value('eng.w')).toBeLessThan(3870);
    sim.dispose();
  });
  test('沒油就發不動', async () => {
    const d = bench(); d.parts.find((p) => p.id === 'eng')!.design = { fuel: 0 };
    const sim = new Sim(mj, plan(mj, d));
    sim.onStep = () => { if (sim.timeUs >= 3e6) throw new SimStop(); };
    await runProgram(loadMicroPython, sim, d.program, () => {});
    expect(sim.value('eng.w')).toBeLessThan(5);
    sim.dispose();
  });
});

describe('引擎車', () => {
  test('整段程式跑完；離合器鎖住時引擎與車輪轉速符合齒比；油箱變輕', async () => {
    const doc = vehicleDoc(), sim = new Sim(mj, plan(mj, doc)); let slip = Infinity, top = 0, pass = false; const fuel = sim.value('engine.fuel');
    sim.onStep = () => {
      const t = sim.timeUs / 1e6;
      if (Math.round(sim.timeUs) % 100000 === 0 && sim.value('gearbox.clutch') === 100 && sim.value('gearbox.gear') === 3) { const out = (sim.jointSpeed('hub_rl') - sim.jointSpeed('hub_rr')) / 2; slip = Math.min(slip, Math.abs(sim.jointSpeed('engine') / (out * 2.035 * 2.866) - 1)); }
      top = Math.max(top, sim.speed());
      if (t > 25) throw new SimStop();
    };
    const err = await runProgram(loadMicroPython, sim, doc.program, (s) => { if (s === 'PASS') pass = true; });
    expect(err).toBeNull(); expect(pass).toBe(true);
    expect(slip).toBeLessThan(0.002);
    expect(top).toBeGreaterThan(14);
    expect(sim.value('engine.fuel')).toBeLessThan(fuel - 0.01);
    expect(Math.abs(sim.speed())).toBeLessThan(0.05);
    sim.dispose();
  }, 30000);
});
