/**
 * 汽油引擎車（真實電氣架構）：機械部分和 vehicle.ts 相同；電氣部分改成真實車輛的做法——
 * 電瓶 → 主保險絲 → 保險絲 → 主繼電器（引擎用電）／油泵繼電器／起動繼電器 → 負載，
 * ESP32 只出 3.3 V 邏輯訊號，經過 5 V 緩衝器與低邊驅動晶片才去推噴油嘴、繼電器、點火線圈。
 * 方塊圖、接線表與還沒做進模擬的部分見 notes/handoff/automotive.md。
 *
 * 注意：AUTOMOTIVE 零件還沒併進 doc.ts 的 TYPES；測試會先暫時登記。
 */
import program from '../programs/vehicleReal.py?raw';
import { DEFAULT_TRIAL, type Doc } from '../core/doc.ts';
import { Maker, pose } from '../core/maker.ts';
import { FACE } from '../core/types.ts';
import { axisAngle, DEG, qmul, type Quat } from '../core/math.ts';

const date = '2026-12-12';
const guess = (value: number) => ({ value, grade: 'D' as const, source: '範例假設', date });
const KERB = '整備重量 1061 kg（2019 MX-5 規格表）扣掉其他零件後分配';

/** 腳位指派（ESP32-DevKitC），程式與接線表都照這張 */
export const PINS = {
  injA: 25, injB: 26, ignA: 27, ignB: 14, mainRelay: 4, pumpRelay: 16, starterRelay: 17,
  etbPwm: 18, etbIna: 19, etbInb: 21, brake: 22, clutch: 23, shiftSelect: 13, shiftGate: 5, steer: 32,
  ckp: 34, cmp: 35, tps1: 36, tps2: 39, vbat: 33,
} as const;
const io = (n: number) => (n === 36 ? 'esp.VP' : n === 39 ? 'esp.VN' : `esp.IO${n}`);

/** 保險絲：id → [型號, 用途] */
export const FUSES: Record<string, [string, string]> = {
  f_main: ['midi125', '主保險絲（電瓶 → 保險絲盒）'], f_steer_l: ['midi60', '左轉向機'], f_steer_r: ['midi60', '右轉向機'],
  f_ecu: ['atof5', '控制電腦常時電源與主繼電器線圈'], f_mainrly: ['atof30', '主繼電器觸點'], f_pump: ['atof20', '油泵'], f_start: ['atof40', '起動電磁開關'],
  f_brake: ['atof15', '煞車致動器'], f_clutch: ['atof15', '離合器致動器'], f_shs: ['atof15', '選檔致動器'], f_shg: ['atof15', '排檔致動器'],
  f_inj: ['atof10', '噴油嘴'], f_ign: ['atof15', '點火線圈'], f_etb: ['atof15', '電子節氣門'], f_sens: ['atof5', '感測器與繼電器線圈'],
};

export function vehicleRealDoc(): Doc {
  const m = new Maker('汽油引擎車（真實電氣）'), AX = 1.1545, R = 0.3082, RAIL = 0.4;
  const steel = { material: 'steel' };
  const body = (value: number) => ({ mass: { value, grade: 'C' as const, source: KERB, date } });
  const along = FACE.front;
  // ── 車架與車身（同 vehicle.ts）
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
  const aft = FACE.back, cz = 0.36;
  m.add('mount_l', 'plate', { name: '左引擎腳', ...steel, design: { x: 0.08, y: 0.14, z: 0.04 }, on: ['rail_l', 'right'], world: pose(0.79, 0.22, cz + 0.05) });
  m.add('engine', 'toyota25', { name: '引擎', on: ['mount_l', 'right'], world: pose(0.55, 0, cz, aft) });
  m.add('mount_r', 'plate', { name: '右引擎腳', ...steel, design: { x: 0.08, y: 0.14, z: 0.04 }, on: ['engine', 'right'], world: pose(0.79, -0.22, cz + 0.05) });
  m.add('gearbox', 'mx5box', { name: '變速箱', on: ['engine', 'bell'] });
  m.add('diff', 'diff', { name: '差速器', on: ['cross_r', 'bottom'], world: pose(-AX, 0, 0.33) });
  m.add('tank', 'tank', { name: '油箱', design: { x: 0.35, y: 0.5, z: 0.2, fuel: 0.6 }, on: ['cross_m', 'top'], world: pose(-0.6, 0, 0.55) });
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
    // 液壓煞車：卡鉗由總泵的油壓推動，沒有電線（模擬待改，見交接筆記）
    m.add(`hub_${c}`, 'hub', { name: `${name}輪轂`, design: { r: 0.05, h: 0.08, out: 0.06 }, on: holder, world: pose(x, s * 0.6375, R, out), over: { mass: guess(8) } });
    m.add(`tyre_${c}`, 'tyre', { name: `${name}輪`, on: [`hub_${c}`, 'shaft'], world: pose(x, s * 0.75, R, out) });
  }
  m.link({ kind: 'drive', engine: 'engine', gearbox: 'gearbox', diff: 'diff', outputs: ['hub_rl', 'hub_rr'], reverse: false });
  m.link({ kind: 'fuel', engine: 'engine', tank: 'tank' });

  // ── 引擎上的電氣零件（位置用引擎本體座標：x 朝上、z 沿曲軸，0 是變速箱接合面）
  const up: Quat = axisAngle([0, 1, 0], Math.PI / 2), fwd: Quat = axisAngle([1, 0, 0], Math.PI);
  const onEngine = (id: string, type: string, name: string, p: [number, number, number], rot: Quat) => m.add(id, type, { name, on: ['engine', 'bell'], local: { pos: p, rot } });
  const cyl = [-0.07, -0.18, -0.29, -0.4];
  cyl.forEach((z, i) => {
    onEngine(`coil${i + 1}`, 'p65twg', `第 ${i + 1} 缸點火線圈`, [0.42, 0, z], up);
    onEngine(`inj${i + 1}`, 'ev14', `第 ${i + 1} 缸噴油嘴`, [0.34, 0.2, z], up);
  });
  onEngine('etb', 'etb60', '電子節氣門', [0.24, 0.23, -0.44], fwd);
  onEngine('ckp', 'haP2', '曲軸位置感測器', [-0.1, 0, -0.49], fwd);
  onEngine('cmp', 'haP', '凸輪位置感測器', [0.33, 0.1, 0], axisAngle([0, 0, 1], 0));
  onEngine('starter', 'starterDW', '起動馬達', [0, -0.24, -0.02], fwd);
  m.add('pump', 'fp165e', { name: '油泵', on: ['tank', 'front'] });

  // ── 電瓶與大電流保險絲：放在後橫樑上（電瓶放後車廂，起動線較長）
  const level: Quat = axisAngle([0, 0, 1], 0), rearTop = 0.45;
  m.add('battery', 'vartaE38', { name: '汽車電瓶', on: ['cross_r', 'top'], world: pose(-AX, 0.2, rearTop, level) });
  [['f_main', -0.05], ['f_steer_l', -0.13], ['f_steer_r', -0.21]].forEach(([id, y]) => m.add(id as string, FUSES[id as string][0], { name: FUSES[id as string][1], on: ['cross_r', 'top'], world: pose(-AX, y as number, rearTop, level) }));

  // ── 保險絲盒、繼電器、控制板：放在左側座椅上方的托盤。
  //    照保險絲盒的做法排成行列，零件之間留 2–3 cm 的走線通道，接點都朝上
  m.add('tray', 'plate', { name: '電控托盤', material: 'al', design: { x: 1.0, y: 0.26, z: 0.003 }, on: ['sill_l', 'top'], world: pose(-0.25, 0.57, 0.6115) });
  const Z = 0.613, put = (id: string, type: string, name: string, x: number, y: number) => m.add(id, type, { name, on: ['tray', 'top'], world: pose(x, 0.57 + y, Z, level) });
  // 第一排：12 顆插片保險絲，間距 6 cm
  Object.keys(FUSES).filter((id) => FUSES[id][0].startsWith('atof')).forEach((id, i) => put(id, FUSES[id][0], FUSES[id][1], -0.72 + i * 0.06, 0.1));
  // 第二排：繼電器、感測器穩壓、調理板
  put('rly_main', 'relay40', '主繼電器', -0.72, 0.035); put('rly_pump', 'relay40', '油泵繼電器', -0.64, 0.035); put('rly_start', 'relay70', '起動繼電器', -0.56, 0.035);
  put('sens5', 'tps5v', '感測器 5 V 穩壓', -0.48, 0.035); put('front', 'adcFront', '類比與脈衝調理板', -0.38, 0.035);
  // 第三排：控制電腦、緩衝器、低邊驅動
  put('reg', 'reg5', '5 V 降壓板（控制電腦）', -0.72, -0.035); put('esp', 'esp32', 'ESP32 控制板', -0.62, -0.035);
  ['act_inj', 'act_ign', 'act_rly', 'act_act'].forEach((id, i) => put(id, 'act125', ['5 V 緩衝器（噴油）', '5 V 緩衝器（點火）', '5 V 緩衝器（繼電器、煞車）', '5 V 緩衝器（離合、換檔）'][i], -0.52 + i * 0.05, -0.035));
  ['lsd_a', 'lsd_b', 'lsd_rly', 'lsd_st'].forEach((id, i) => put(id, 'vnld5090', ['低邊驅動（噴油 1、4）', '低邊驅動（噴油 2、3）', '低邊驅動（主繼電器、油泵）', '低邊驅動（起動繼電器）'][i], -0.32 + i * 0.05, -0.035));
  // 第四排：節氣門 H 橋
  put('etb_drv', 'driver', '節氣門 H 橋', -0.62, -0.1);

  // ── 踏板與排檔致動器：用支架固定在座椅（左車側）內側面、高於縱樑，推桿朝前、接點朝車內。
  //    煞車與離合器在前（腳踏位置），選檔與排檔在後（排檔桿位置），各上下兩支
  const side: Quat = qmul(axisAngle([1, 0, 0], -Math.PI / 2), axisAngle([0, 1, 0], Math.PI / 2));
  [['act_brake', '煞車踏板致動器', -0.12, 0.47], ['act_clutch', '離合器踏板致動器', -0.12, 0.53], ['act_shs', '選檔致動器', -0.62, 0.47], ['act_shg', '排檔致動器', -0.62, 0.53]].forEach(([id, name, x, z]) =>
    m.add(id as string, 'servoCyl', { name: name as string, on: ['sill_l', 'right'], world: pose(x as number, 0.43 - 0.022, z as number, side) }));

  // ── 接線
  const W = (...w: [string, string][]) => m.wire(...w);
  const gnd = (...t: string[]) => t.forEach((x) => W(['battery.-', x]));
  // 電瓶正極：主保險絲、兩個轉向機保險絲、起動馬達 30（不經保險絲，見筆記）
  W(['battery.+', 'f_main.IN'], ['battery.+', 'f_steer_l.IN'], ['battery.+', 'f_steer_r.IN'], ['battery.+', 'starter.30']);
  for (const id of ['f_ecu', 'f_mainrly', 'f_pump', 'f_start', 'f_brake', 'f_clutch', 'f_shs', 'f_shg']) W(['f_main.OUT', `${id}.IN`]);
  // 主繼電器：常時電源給線圈，ESP32 經低邊驅動拉 86 到地
  W(['f_mainrly.OUT', 'rly_main.30'], ['f_ecu.OUT', 'rly_main.85'], ['rly_main.86', 'lsd_rly.DRAIN1']);
  for (const id of ['f_inj', 'f_ign', 'f_etb', 'f_sens']) W(['rly_main.87', `${id}.IN`]);
  W(['f_pump.OUT', 'rly_pump.30'], ['f_sens.OUT', 'rly_pump.85'], ['rly_pump.86', 'lsd_rly.DRAIN2'], ['rly_pump.87', 'pump.+']);
  W(['f_start.OUT', 'rly_start.30'], ['f_sens.OUT', 'rly_start.85'], ['rly_start.86', 'lsd_st.DRAIN1'], ['rly_start.87', 'starter.50']);
  // 控制電腦電源
  W(['f_ecu.OUT', 'reg.VIN'], ['reg.VOUT', 'esp.5V']);
  for (const id of ['act_inj', 'act_ign', 'act_rly', 'act_act']) W(['reg.VOUT', `${id}.VCC`]);
  W(['f_sens.OUT', 'sens5.VIN'], ['sens5.VOUT', 'etb.5V'], ['sens5.VOUT', 'ckp.US'], ['sens5.VOUT', 'cmp.US']);
  // 噴油：一缸一路低邊開關；同一對（1、4／2、3）共用一支 ESP32 腳（半順序噴射）
  W(['f_inj.OUT', 'inj1.+'], ['f_inj.OUT', 'inj2.+'], ['f_inj.OUT', 'inj3.+'], ['f_inj.OUT', 'inj4.+']);
  W(['inj1.-', 'lsd_a.DRAIN1'], ['inj4.-', 'lsd_a.DRAIN2'], ['inj2.-', 'lsd_b.DRAIN1'], ['inj3.-', 'lsd_b.DRAIN2']);
  W([io(PINS.injA), 'act_inj.A1'], [io(PINS.injA), 'act_inj.A2'], [io(PINS.injB), 'act_inj.A3'], [io(PINS.injB), 'act_inj.A4']);
  W(['act_inj.Y1', 'lsd_a.IN1'], ['act_inj.Y2', 'lsd_a.IN2'], ['act_inj.Y3', 'lsd_b.IN1'], ['act_inj.Y4', 'lsd_b.IN2']);
  // 點火：線圈內建功率晶體，5 V 緩衝器直接給觸發電流；1、4 與 2、3 成對（浪費火花）
  for (let i = 1; i <= 4; i++) W(['f_ign.OUT', `coil${i}.BAT`]);
  W([io(PINS.ignA), 'act_ign.A1'], [io(PINS.ignA), 'act_ign.A2'], [io(PINS.ignB), 'act_ign.A3'], [io(PINS.ignB), 'act_ign.A4']);
  W(['act_ign.Y1', 'coil1.IGT'], ['act_ign.Y2', 'coil4.IGT'], ['act_ign.Y3', 'coil2.IGT'], ['act_ign.Y4', 'coil3.IGT']);
  // 繼電器與煞車
  W([io(PINS.mainRelay), 'act_rly.A1'], ['act_rly.Y1', 'lsd_rly.IN1'], [io(PINS.pumpRelay), 'act_rly.A2'], ['act_rly.Y2', 'lsd_rly.IN2'], [io(PINS.starterRelay), 'act_rly.A3'], ['act_rly.Y3', 'lsd_st.IN1']);
  W([io(PINS.brake), 'act_rly.A4'], ['act_rly.Y4', 'act_brake.PWM'], [io(PINS.clutch), 'act_act.A1'], ['act_act.Y1', 'act_clutch.PWM'], [io(PINS.shiftSelect), 'act_act.A2'], ['act_act.Y2', 'act_shs.PWM'], [io(PINS.shiftGate), 'act_act.A3'], ['act_act.Y3', 'act_shg.PWM']);
  W(['f_brake.OUT', 'act_brake.V+'], ['f_clutch.OUT', 'act_clutch.V+'], ['f_shs.OUT', 'act_shs.V+'], ['f_shg.OUT', 'act_shg.V+']);
  // 電子節氣門：H 橋 + 兩路位置感測器
  W(['f_etb.OUT', 'etb_drv.VIN'], ['esp.3V3', 'etb_drv.VDD'], ['etb_drv.OUTA', 'etb.M+'], ['etb_drv.OUTB', 'etb.M-']);
  W([io(PINS.etbPwm), 'etb_drv.PWM'], [io(PINS.etbIna), 'etb_drv.INA'], [io(PINS.etbInb), 'etb_drv.INB']);
  // 調理板：感測器 → 分壓或上拉 → ESP32 只能輸入的腳
  W(['esp.3V3', 'front.3V3'], ['etb.TPS1', 'front.TPS1_IN'], ['etb.TPS2', 'front.TPS2_IN'], ['f_ecu.OUT', 'front.VBAT_IN'], ['ckp.SIG', 'front.CKP_IN'], ['cmp.SIG', 'front.CMP_IN']);
  W(['front.TPS1', io(PINS.tps1)], ['front.TPS2', io(PINS.tps2)], ['front.VBAT', io(PINS.vbat)], ['front.CKP', io(PINS.ckp)], ['front.CMP', io(PINS.cmp)]);
  // 轉向機（線傳轉向的替代品，見筆記）
  for (const l of ['l', 'r']) W([`f_steer_${l}.OUT`, `steer_${l}.V+`], [io(PINS.steer), `steer_${l}.SIG`]);
  // 車身接地：全部回到電瓶負極（實車是車身與引擎接地線）
  gnd('starter.GND', 'pump.-', 'reg.GND', 'esp.GND1', 'sens5.GND', 'etb.GND', 'ckp.GND', 'cmp.GND', 'front.GND', 'etb_drv.GND', 'steer_l.GND', 'steer_r.GND',
    ...['act_inj', 'act_ign', 'act_rly', 'act_act'].map((x) => `${x}.GND`), ...['lsd_a', 'lsd_b', 'lsd_rly', 'lsd_st'].map((x) => `${x}.SOURCE`),
    ...[1, 2, 3, 4].map((i) => `coil${i}.GND`), ...['act_brake', 'act_clutch', 'act_shs', 'act_shg'].map((x) => `${x}.GND`));

  m.doc.program = program;
  m.doc.env.cda = 0.6;
  m.doc.trial = { ...DEFAULT_TRIAL, seconds: 25, pushForce: 0, maxTilt: 30, needPass: true };
  return m.doc;
}
