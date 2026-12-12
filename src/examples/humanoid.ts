/** 小型人形：16 顆 STS3215，每腿 5 個、每手 3 個自由度，站高約 55 cm */
import program from '../programs/humanoid.py?raw';
import { DEFAULT_TRIAL, type Doc } from '../core/doc.ts';
import { Maker, pose } from '../core/maker.ts';
import type { Vec3 } from '../core/math.ts';
import { BACK, finish, HORN, servo, T, X, Y, yoke } from './servo.ts';

const DOWN: Vec3 = [0, 0, -1], UP: Vec3 = [0, 0, 1];
export function humanoidDoc(): Doc {
  const m = new Maker('小型人形'), PAD = 0.002, SOLE = 0.003, hipY = 0.045;
  // 由地面往上排的軸心高度
  const ankleR = PAD + SOLE + T + 0.02, ankleP = ankleR + BACK + T + 0.022, knee = ankleP + BACK + T + 0.043, hipP = knee + BACK + T + 0.043, hipR = hipP + BACK + T + 0.022, waist = hipR + BACK;
  const P = 0.003, mid = waist + P + 0.04, top = mid + P + 0.04, board = { material: 'al', design: { x: 0.08, y: 0.14, z: P } };
  m.add('pelvis', 'plate', { name: '骨盆板', ...board, world: pose(0, 0, waist + P / 2) });
  const posts = (k: string, on: string, z: number) => [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(([a, b], i) => m.add(`${k}${i + 1}`, 'rod', { name: `軀幹支柱 ${k === 'post' ? i + 1 : i + 5}`, material: 'al', design: { r: 0.003, h: 0.04 }, on: [on, 'top'], world: pose(a * 0.035, b * 0.065, z + 0.02) }));
  posts('post', 'pelvis', waist + P);
  m.add('deck', 'plate', { name: '電路板層', ...board, on: ['post1', 'top'], world: pose(0, 0, mid + P / 2) });
  posts('spine', 'deck', mid + P);
  m.add('chest', 'plate', { name: '肩板', ...board, on: ['spine1', 'top'], world: pose(0, 0, top + P / 2) });
  m.add('battery', 'lipo3s', { name: '電池', on: ['pelvis', 'top'], world: pose(0, 0, waist + P, [Math.SQRT1_2, 0, 0, Math.SQRT1_2]) });
  m.add('controller', 'esp32', { name: 'ESP32 控制板', on: ['deck', 'top'], world: pose(0, 0.032, mid + P) });
  m.add('imu', 'imu', { name: '慣性感測器', on: ['deck', 'top'], world: pose(0.015, 0, mid + P) });
  m.add('adapter', 'busAdapter', { name: '伺服轉接板', on: ['deck', 'top'], world: pose(0, -0.04, mid + P) });
  m.add('reg', 'reg5', { name: '5 V 降壓板', on: ['deck', 'top'], world: pose(-0.022, 0, mid + P) });
  // 頭
  m.add('neck', 'rod', { name: '脖子', material: 'al', design: { r: 0.008, h: 0.045 }, on: ['chest', 'top'], world: pose(0, 0, top + P + 0.0225) });
  m.add('head', 'plate', { name: '頭', material: 'pla', design: { x: 0.05, y: 0.06, z: 0.055, fill: 0.25 }, on: ['neck', 'top'], world: pose(0, 0, top + P + 0.045 + 0.0275) });

  ([['L', 1, '左'], ['R', -1, '右']] as const).forEach(([s, k, side], i) => {
    const y = k * hipY, n = 1 + i * 5, id = (x: string) => `${x}${s}`;
    const leg = (x: string, name: string, num: number, on: [string, string], z: number, axis: Vec3, lo: number, hi: number) => servo(m, { id: id(x), name: side + name, n: num, lo, hi }, on, [0, y, z], DOWN, axis);
    leg('hipRoll', '髖側擺', n, ['pelvis', 'bottom'], hipR, X, -30, 30);
    yoke(m, id('hipFork'), `${side}髖支架`, id('hipRoll'), [0, y, hipR], DOWN, X, 0.022);
    leg('hip', '髖前後', n + 1, [id('hipFork'), 'bottom'], hipP, Y, -100, 45);
    yoke(m, id('thigh'), `${side}大腿`, id('hip'), [0, y, hipP], DOWN, Y, 0.043);
    leg('knee', '膝', n + 2, [id('thigh'), 'bottom'], knee, Y, -10, 110);
    yoke(m, id('shin'), `${side}小腿`, id('knee'), [0, y, knee], DOWN, Y, 0.043);
    leg('ankle', '踝前後', n + 3, [id('shin'), 'bottom'], ankleP, Y, -60, 60);
    yoke(m, id('ankleFork'), `${side}踝支架`, id('ankle'), [0, y, ankleP], DOWN, Y, 0.022);
    leg('ankleRoll', '踝側擺', n + 4, [id('ankleFork'), 'bottom'], ankleR, X, -30, 30);
    yoke(m, id('footFork'), `${side}腳支架`, id('ankleRoll'), [0, y, ankleR], DOWN, X, 0.02);
    m.add(id('foot'), 'plate', { name: `${side}腳板`, material: 'al', design: { x: 0.11, y: 0.066, z: SOLE }, on: [id('footFork'), 'bottom'], world: pose(0.008, y + k * 0.004, PAD + SOLE / 2) });
    m.add(id('pad'), 'plate', { name: `${side}腳底膠墊`, material: 'rubber', design: { x: 0.11, y: 0.066, z: PAD }, on: [id('foot'), 'bottom'], world: pose(0.008, y + k * 0.004, PAD / 2) });

    // 手：肩膀立在肩板上，輸出盤朝外
    const a = 11 + i * 3, sh = top + P + BACK, O: Vec3 = [0, k, 0], sy = k * 0.05, ry = sy + k * (HORN + BACK), el = sh - 0.045 - T - BACK;
    servo(m, { id: id('shoulder'), name: `${side}肩前後`, n: a, lo: -170, hi: 170 }, ['chest', 'top'], [0, sy, sh], UP, O);
    servo(m, { id: id('armRoll'), name: `${side}肩側舉`, n: a + 1, lo: i ? -100 : -10, hi: i ? 10 : 100 }, [id('shoulder'), 'horn'], [0, ry, sh], O, X);
    yoke(m, id('upperArm'), `${side}上臂`, id('armRoll'), [0, ry, sh], DOWN, X, 0.045);
    servo(m, { id: id('elbow'), name: `${side}肘`, n: a + 2, lo: -120, hi: 10 }, [id('upperArm'), 'bottom'], [0, ry, el], DOWN, Y);
    yoke(m, id('forearm'), `${side}前臂`, id('elbow'), [0, ry, el], DOWN, Y, 0.03);
    m.add(id('hand'), 'ball', { name: `${side}手`, material: 'pla', design: { r: 0.014, h: 0.03, fill: 0.4 }, on: [id('forearm'), 'bottom'], world: pose(0, ry, el - 0.03 - T - 0.029) });
  });
  m.doc.program = program;
  m.doc.trial = { ...DEFAULT_TRIAL, seconds: 50, needPass: true, maxTilt: 40 };
  return finish(m);
}
