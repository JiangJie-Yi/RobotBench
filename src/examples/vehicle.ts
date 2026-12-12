/** 汽油引擎車：2.5 L 引擎、離合器、六速手排、差速器、四輪避震、前輪轉向 */
import program from '../programs/vehicle.py?raw';
import { DEFAULT_TRIAL, type Doc } from '../core/doc.ts';
import { Maker, pose } from '../core/maker.ts';
import { FACE } from '../core/types.ts';
import { axisAngle, DEG } from '../core/math.ts';

const date = '2026-12-11';
const guess = (value: number) => ({ value, grade: 'D' as const, source: '範例假設', date });
const KERB = '整備重量 1061 kg（2019 MX-5 規格表）扣掉其他零件後分配';

export function vehicleDoc(): Doc {
  const m = new Maker('汽油引擎車'), AX = 1.1545, R = 0.3082, RAIL = 0.4;
  const steel = { material: 'steel' };
  const body = (value: number) => ({ mass: { value, grade: 'C' as const, source: KERB, date } });
  const along = FACE.front; // 方管軸向朝前
  m.add('rail_l', 'boxTube', { name: '左縱樑', ...steel, design: { x: 0.08, y: 0.08, t: 0.004, h: 3.4 }, world: pose(0, 0.33, RAIL, along) });
  m.add('cross_m', 'plate', { name: '中橫樑', ...steel, design: { x: 0.08, y: 0.74, z: 0.01 }, on: ['rail_l', 'back'], world: pose(-0.3, 0, 0.445) });
  m.add('rail_r', 'boxTube', { name: '右縱樑', ...steel, design: { x: 0.08, y: 0.08, t: 0.004, h: 3.4 }, on: ['cross_m', 'bottom'], world: pose(0, -0.33, RAIL, along) });
  m.add('cross_r', 'plate', { name: '後橫樑', ...steel, design: { x: 0.3, y: 0.74, z: 0.01 }, on: ['rail_l', 'back'], world: pose(-AX, 0, 0.445) });
  m.add('nose', 'plate', { name: '前車身', ...steel, design: { x: 0.35, y: 1.3, z: 0.25, fill: 0.05 }, on: ['rail_l', 'back'], world: pose(1.7, 0, 0.565), over: body(127) });
  m.add('tail', 'plate', { name: '後車身', ...steel, design: { x: 0.35, y: 1.3, z: 0.25, fill: 0.05 }, on: ['rail_l', 'back'], world: pose(-1.7, 0, 0.565), over: body(122) });
  for (const [k, s] of [['l', 1], ['r', -1]] as const) {
    const side = s > 0 ? '左' : '右', rail = `rail_${k}`;
    m.add(`floor_${k}`, 'plate', { name: `${side}地板`, ...steel, design: { x: 1.1, y: 0.6, z: 0.004 }, on: [rail, 'front'], world: pose(-0.25, s * 0.42, 0.358) });
    m.add(`sill_${k}`, 'plate', { name: `${side}車側與座椅`, ...steel, design: { x: 1.1, y: 0.28, z: 0.25, fill: 0.05 }, on: [`floor_${k}`, 'top'], world: pose(-0.25, s * 0.57, 0.485), over: body(151) });
  }

  // ── 動力：曲軸朝後
  const aft = FACE.back, cz = 0.36;
  m.add('mount_l', 'plate', { name: '左引擎腳', ...steel, design: { x: 0.08, y: 0.14, z: 0.04 }, on: ['rail_l', 'right'], world: pose(0.79, 0.22, cz + 0.05) });
  m.add('engine', 'toyota25', { name: '引擎', on: ['mount_l', 'right'], world: pose(0.55, 0, cz, aft) });
  m.add('mount_r', 'plate', { name: '右引擎腳', ...steel, design: { x: 0.08, y: 0.14, z: 0.04 }, on: ['engine', 'right'], world: pose(0.79, -0.22, cz + 0.05) });
  m.add('gearbox', 'mx5box', { name: '變速箱', on: ['engine', 'bell'] });
  m.add('diff', 'diff', { name: '差速器', on: ['cross_r', 'bottom'], world: pose(-AX, 0, 0.33) });
  m.add('tank', 'tank', { name: '油箱', design: { x: 0.35, y: 0.5, z: 0.2, fuel: 0.6 }, on: ['cross_m', 'top'], world: pose(-0.6, 0, 0.55) });

  // ── 四個角：避震器往下伸，彈簧把輪子往下推
  const load = 2350, k = 28000;
  for (const [f, x] of [['f', AX], ['r', -AX]] as const) for (const [l, s] of [['l', 1], ['r', -1]] as const) {
    const c = f + l, name = `${s > 0 ? '左' : '右'}${f === 'f' ? '前' : '後'}`, front = f === 'f', rod = front ? 0.3668 : 0.3782, out = s > 0 ? FACE.left : FACE.right;
    m.add(`tower_${c}`, 'plate', { name: `${name}避震塔`, ...steel, design: { x: 0.1, y: 0.085, z: front ? 0.27 : 0.26, fill: 0.2 }, on: [`rail_${l}`, 'back'], world: pose(x, s * 0.3425, front ? 0.575 : 0.58) });
    m.add(`shock_${c}`, 'slider', {
      name: `${name}避震器`, design: { r: 0.035, h: 0.22, rod: 0.018, out: 0.12, lo: -0.07, hi: 0.07 }, on: [`tower_${c}`, s > 0 ? 'left' : 'right'], world: pose(x, s * 0.42, rod + 0.12, FACE.bottom),
      over: { stiffness: guess(k), damping: guess(2200), rest: guess(load / k), friction: guess(20) },
    });
    m.add(`carrier_${c}`, 'plate', { name: `${name}輪架`, ...steel, design: { x: 0.08, y: front ? 0.18 : 0.26, z: 0.02 }, on: [`shock_${c}`, 'rod'], world: pose(x, s * (front ? 0.46 : 0.5), rod - 0.01) });
    let holder: [string, string] = [`carrier_${c}`, 'bottom'];
    if (front) {
      m.add(`steer_${l}`, 'servo', {
        name: `${name}轉向機`, design: { r: 0.04, h: 0.08, lo: -35 * DEG, hi: 35 * DEG }, on: [`carrier_${c}`, 'bottom'], world: pose(x, s * 0.51, 0.2668, FACE.bottom),
        over: { torquePerAmp: guess(30), stallCurrent: guess(40), noLoadSpeed: guess(5), friction: guess(8), armature: guess(2), mass: guess(6), noLoadCurrent: guess(1), full: guess(0.06) },
      });
      m.add(`knuckle_${l}`, 'plate', { name: `${name}轉向節`, ...steel, design: { x: 0.08, y: 0.17, z: 0.02 }, on: [`steer_${l}`, 'horn'], world: pose(x, s * 0.545, 0.248) });
      holder = [`knuckle_${l}`, 'top'];
    }
    m.add(`hub_${c}`, 'hub', { name: `${name}輪轂`, design: { r: 0.05, h: 0.08, out: 0.06 }, on: holder, world: pose(x, s * 0.6375, R, out), over: { mass: guess(8) } });
    m.add(`tyre_${c}`, 'tyre', { name: `${name}輪`, on: [`hub_${c}`, 'shaft'], world: pose(x, s * 0.75, R, out) });
  }
  m.link({ kind: 'drive', engine: 'engine', gearbox: 'gearbox', diff: 'diff', outputs: ['hub_rl', 'hub_rr'], reverse: false });
  m.link({ kind: 'fuel', engine: 'engine', tank: 'tank' });

  // ── 電：放在左側座椅上方的托盤
  m.add('tray', 'plate', { name: '電控托盤', material: 'al', design: { x: 0.5, y: 0.24, z: 0.003 }, on: ['sill_l', 'top'], world: pose(-0.25, 0.57, 0.6115) });
  const Z = 0.613, put = (id: string, type: string, x: number, y: number, o: object = {}) => m.add(id, type, { on: ['tray', 'top'], world: pose(x, 0.57 + y, Z, axisAngle([0, 0, 1], 0)), ...o });
  put('battery', 'battery', -0.4, 0, { name: '汽車電瓶', design: { x: 0.18, y: 0.2, z: 0.18 }, over: { voltage: guess(12.5), full: guess(13.2), resistance: guess(0.008), capacity: guess(45), mass: guess(13), maxCurrent: guess(400) } });
  put('reg', 'reg5', -0.24, 0, { name: '5 V 降壓板' });
  put('esp', 'esp32', -0.15, 0, { name: 'ESP32 控制板' });
  put('imu', 'imu', -0.07, 0, { name: '慣性感測器' });
  const gnd = (id: string) => m.wire(['battery.+', `${id}.12V`], ['battery.-', `${id}.GND`]);
  m.wire(['battery.+', 'reg.VIN'], ['battery.-', 'reg.GND'], ['reg.VOUT', 'esp.5V'], ['reg.GND', 'esp.GND1'], ['esp.3V3', 'imu.VIN'], ['esp.GND3', 'imu.GND'], ['esp.IO21', 'imu.SDA'], ['esp.IO22', 'imu.SCL']);
  gnd('engine'); gnd('gearbox');
  m.wire(['esp.IO25', 'engine.THR'], ['esp.IO26', 'engine.IGN'], ['esp.IO27', 'engine.START'], ['engine.RPM', 'esp.IO34'], ['esp.IO32', 'gearbox.CLT'], ['esp.IO33', 'gearbox.SEL']);
  for (const c of ['fl', 'fr', 'rl', 'rr']) { gnd(`hub_${c}`); m.wire(['esp.IO18', `hub_${c}.BRK`]); }
  for (const l of ['l', 'r']) m.wire(['battery.+', `steer_${l}.V+`], ['battery.-', `steer_${l}.GND`], ['esp.IO19', `steer_${l}.SIG`]);
  m.doc.program = program;
  m.doc.env.cda = 0.6;
  m.doc.trial = { ...DEFAULT_TRIAL, seconds: 25, pushForce: 0, maxTilt: 30, needPass: true };
  return m.doc;
}
