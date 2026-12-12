import { describe, expect, test } from 'vitest';
import loadMujoco from '@mujoco/mujoco';
import { loadMicroPython } from '@micropython/micropython-webassembly-pyscript/micropython.mjs';
import { autoWire } from '../src/core/autowire.ts';
import { analyze } from '../src/core/circuit.ts';
import { placeAll, resolveAll, sameWire, type Wire } from '../src/core/doc.ts';
import { Maker } from '../src/core/maker.ts';
import { pinout } from '../src/core/pinout.ts';
import { runTrial } from '../src/core/run.ts';
import { plan } from '../src/core/sim.ts';
import { CAR_WIRES, carDoc } from '../src/examples/car.ts';

const car = carDoc(), R = resolveAll(car), check = (wires: readonly Wire[]) => analyze({ wires: [...wires] }, R);
const without = (...t: string[]) => CAR_WIRES.filter((w) => !t.includes(w[0]) && !t.includes(w[1]));
const plus = (base: readonly Wire[], ...w: Wire[]) => [...base, ...w];

describe('電路檢查', () => {
  test('平衡車接法沒有問題，腳位對應範例程式', () => {
    const a = check(CAR_WIRES);
    expect(a.issues).toEqual([]);
    expect(a.ready).toBe(true);
    expect(a.circuit.imus).toEqual({ imu: { sda: 21, scl: 22 } });
    expect(a.circuit.drivers).toEqual({ driverL: { ina: 25, inb: 26, pwm: 27 }, driverR: { ina: 18, inb: 19, pwm: 23 } });
    expect(a.circuit.motors).toEqual({ motorL: { driver: 'driverL', sign: 1 }, motorR: { driver: 'driverR', sign: -1 } });
    expect(a.circuit.encoders).toEqual({ motorL: { a: 34, b: 35 }, motorR: { a: 39, b: 36 } });
  });
  test('沒接線就沒電，但不算危險', () => { const a = check([]); expect(a.ready).toBe(false); expect(a.issues.some((i) => i.danger)).toBe(false); });
  test('拔掉任何一條線都會被發現', () => { for (const w of CAR_WIRES) expect([w.join(), check(CAR_WIRES.filter((x) => !sameWire(x, w))).issues.length > 0]).toEqual([w.join(), true]); });
  test.each<[string, readonly Wire[], RegExp]>([
    ['電池短路', [['battery.+', 'battery.-']], /短路/],
    ['電池直接進 ESP32 5V', [['battery.+', 'controller.5V'], ['battery.-', 'controller.GND1']], /最高 5.5 V/],
    ['電池接到 GPIO', plus(CAR_WIRES, ['battery.+', 'controller.IO32']), /直接接到 12.6 V/],
    ['編碼器沒經過電平轉換', plus(without('motorL.A'), ['motorL.A', 'controller.IO34']), /5 V 訊號/],
    ['感測器改接 5 V', plus(without('imu.VIN'), ['imu.VIN', 'regulator.VOUT']), /SDA 是 5 V 訊號/],
    ['5 V 和 3.3 V 互接', plus(CAR_WIRES, ['regulator.VOUT', 'controller.3V3']), /互相灌電/],
    ['降壓板接反', [['battery.+', 'regulator.GND'], ['battery.-', 'regulator.VIN']], /接反/],
    ['驅動板輸出接到 ESP32', plus(CAR_WIRES, ['driverL.OUTA', 'controller.IO32']), /大電流輸出/],
    ['驅動板兩個輸出短路', plus(CAR_WIRES, ['driverL.OUTA', 'driverL.OUTB']), /大電流輸出/],
    ['馬達直接接電池', plus(without('motorL.M1', 'motorL.M2'), ['motorL.M1', 'battery.+'], ['motorL.M2', 'battery.-']), /只能接驅動板/],
    ['驅動板邏輯電源接電池', plus(without('driverL.VDD'), ['driverL.VDD', 'battery.+']), /VDD 最高/],
    ['編碼器輸出互接', plus(CAR_WIRES, ['motorL.A', 'motorL.B']), /兩個輸出/],
  ])('%s 不能通電', (_n, wires, text) => { const a = check(wires); expect(a.issues.filter((i) => i.danger).map((i) => i.text).join('\n')).toMatch(text); expect(a.ready).toBe(false); });
  test('換別的接地腳或串接也算接通', () => expect(check(plus(without('imu.GND', 'imu.VIN'), ['imu.GND', 'driverL.GND'], ['imu.VIN', 'driverL.VDD'])).issues).toEqual([]));
  test('輸入專用腳不能推驅動板', () => expect(check(plus(without('driverL.PWM', 'shifter.L1'), ['driverL.PWM', 'controller.IO34'])).issues.some((i) => i.text.includes('只能輸入'))).toBe(true));
  test('兩顆電池：串聯電壓相加，並聯要擋', () => {
    const m = new Maker('x'); m.add('a', 'lipo3s'); m.add('b', 'lipo3s'); m.add('r', 'regulator');
    const Q = resolveAll(m.doc), full = Q.get('a')!.s.full;
    const s = analyze({ wires: [['a.+', 'b.-'], ['b.+', 'r.VIN'], ['a.-', 'r.GND']] }, Q);
    expect(s.circuit.feeds.r.volts).toBeCloseTo(2 * full, 9); expect(s.circuit.feeds.r.batteries).toEqual(['a', 'b']);
    expect(analyze({ wires: [['a.+', 'b.+'], ['a.-', 'b.-']] }, Q).issues.some((i) => i.danger && /灌電/.test(i.text))).toBe(true);
    expect(analyze({ wires: [['a.+', 'b.-'], ['b.+', 'a.-']] }, Q).issues.some((i) => i.danger && /短路/.test(i.text))).toBe(true);
  });
  test('匯流排上兩顆伺服 ID 相同會提醒', () => {
    const m = new Maker('x'); m.add('bat', 'lipo3s'); m.add('reg', 'reg5'); m.add('esp', 'esp32'); m.add('ad', 'busAdapter'); m.add('s1', 'sts3215', { design: { id: 4 } }); m.add('s2', 'sts3215', { design: { id: 4 } });
    const Q = resolveAll(m.doc), w = autoWire(m.doc, Q, placeAll(m.doc, Q));
    expect(w.short).toEqual([]);
    const a = analyze({ wires: w.wires }, Q);
    expect(a.circuit.buses[0].servos.sort()).toEqual(['s1', 's2']);
    expect(a.issues.map((i) => i.text).join()).toMatch(/ID 都是 4/);
  });
});

describe('自動接線', () => {
  test('從零接好平衡車，接完沒有問題', () => {
    const a = autoWire({ ...car, wires: [] }, R, placeAll(car, R));
    expect(a.short).toEqual([]);
    expect(check(a.wires).issues).toEqual([]);
  });
  test('不動使用者接好的線', () => {
    const mine: Wire[] = [['controller.IO4', 'imu.SDA']], a = autoWire({ ...car, wires: mine }, R, placeAll(car, R));
    expect(a.wires.flat().includes('imu.SDA')).toBe(false);
    expect(check([...mine, ...a.wires]).circuit.imus.imu.sda).toBe(4);
  });
  test('缺零件會說缺什麼', () => {
    const m = new Maker('x'); m.add('bat', 'lipo3s'); m.add('esp', 'esp32'); m.add('mot', 'motor25');
    const Q = resolveAll(m.doc), s = autoWire(m.doc, Q, placeAll(m.doc, Q)).short.join();
    expect(s).toMatch(/5 V 降壓板/); expect(s).toMatch(/驅動板/); expect(s).toMatch(/電平轉換板/);
  });
  test('自動產生的腳位設定可以直接執行', async () => {
    const doc = { ...car, program: `${pinout(check(CAR_WIRES).circuit, R)}\nprint('PASS')`, trial: { ...car.trial, seconds: 0.5, needPass: true } };
    const r = await runTrial(await loadMujoco(), loadMicroPython, plan(await loadMujoco(), doc), 1, false);
    expect([r.error, r.passed]).toEqual([null, true]);
  });
});

describe('接錯的後果', () => {
  const swap = (a: string, b: string) => CAR_WIRES.map((w): Wire => [w[0] === a ? b : w[0] === b ? a : w[0], w[1] === a ? b : w[1] === b ? a : w[1]]);
  const drive = async (wires: readonly Wire[], program = car.program) => { const mj = await loadMujoco(); return runTrial(mj, loadMicroPython, plan(mj, { ...car, wires: [...wires], program }), 1, false); };
  test('SDA、SCL 對調讀不到感測器', async () => expect((await drive(swap('imu.SDA', 'imu.SCL'))).error).toContain('ENODEV'));
  test('沒接感測器電源讀不到', async () => expect((await drive(without('imu.VIN'))).error).toContain('ENODEV'));
  test('一顆馬達線接反不會過關', async () => expect((await drive(swap('motorR.M1', 'motorR.M2'))).ok).toBe(false));
  test('兩顆馬達都反會倒', async () => expect((await drive(CAR_WIRES.map(([a, b]): Wire => [a, b].map((t) => (/^motor.\.M/.test(t) ? t.replace(/M[12]$/, (m) => (m === 'M1' ? 'M2' : 'M1')) : t)) as [string, string]))).failedAt).not.toBeNull());
  test('換腳位後要改程式才會動', async () => {
    const w = plus(without('imu.SDA'), ['imu.SDA', 'controller.IO4']);
    expect((await drive(w)).error).toContain('ENODEV');
    expect((await drive(w, car.program.replace('sda=Pin(21)', 'sda=Pin(4)'))).ok).toBe(true);
  });
}, 60000);
