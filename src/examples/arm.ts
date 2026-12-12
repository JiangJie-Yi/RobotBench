/** 桌上手臂：4 個關節加夾爪，把木塊從右邊夾到左邊 */
import program from '../programs/arm.py?raw';
import { DEFAULT_TRIAL, type Doc } from '../core/doc.ts';
import { Maker, pose } from '../core/maker.ts';
import type { Vec3 } from '../core/math.ts';
import { BACK, basis, finish, HORN, servo, T, X, Y, yoke } from './servo.ts';

const UP: Vec3 = [0, 0, 1];
export function armDoc(): Doc {
  const m = new Maker('桌上手臂'), yaw = 0.05, shoulder = yaw + HORN + BACK, elbow = shoulder + 0.06 + T + BACK, wrist = elbow + 0.05 + T + BACK, grip = wrist + 0.022 + T + BACK;
  m.add('base', 'plate', { name: '底板', material: 'al', fixed: true, design: { x: 0.2, y: 0.16, z: 0.006 }, world: pose(-0.075, 0, 0.003) });
  m.add('column', 'boxTube', { name: '立柱', material: 'al', design: { x: 0.03, y: 0.03, t: 0.002, h: 0.06 }, on: ['base', 'top'], world: pose(-BACK - 0.015, 0, 0.036) });
  servo(m, { id: 'yaw', name: '底座旋轉', n: 1, lo: -120, hi: 120 }, ['column', 'front'], [0, 0, yaw], X, UP);
  servo(m, { id: 'shoulder', name: '肩', n: 2, lo: -100, hi: 100 }, ['yaw', 'horn'], [0, 0, shoulder], UP, Y);
  yoke(m, 'upper', '上臂', 'shoulder', [0, 0, shoulder], UP, Y, 0.06);
  servo(m, { id: 'elbow', name: '肘', n: 3, lo: -115, hi: 115 }, ['upper', 'bottom'], [0, 0, elbow], UP, Y);
  yoke(m, 'fore', '前臂', 'elbow', [0, 0, elbow], UP, Y, 0.05);
  servo(m, { id: 'wrist', name: '腕', n: 4, lo: -115, hi: 115 }, ['fore', 'bottom'], [0, 0, wrist], UP, Y);
  yoke(m, 'hand', '手掌支架', 'wrist', [0, 0, wrist], UP, Y, 0.022);
  // 夾爪：一片固定在殼側面，一片跟著輸出軸轉
  servo(m, { id: 'grip', name: '夾爪', n: 5, lo: -15, hi: 80 }, ['hand', 'bottom'], [0, 0, grip], UP, Y);
  m.add('fixedFinger', 'plate', { name: '固定指', material: 'al', design: { x: 0.003, y: 0.024, z: 0.1 }, on: ['grip', 'left'], world: pose(-0.0139, 0, grip + 0.025) });
  yoke(m, 'jaw', '活動爪座', 'grip', [0, 0, grip], UP, Y, 0.02, 0.016);
  m.add('finger', 'plate', { name: '活動指', material: 'al', design: { x: 0.003, y: 0.024, z: 0.053 }, on: ['jaw', 'bottom'], world: pose(0.0065, 0, grip + 0.022 + 0.0265) });
  m.add('fingerPad', 'plate', { name: '活動指膠墊', material: 'rubber', design: { x: 0.002, y: 0.024, z: 0.03 }, on: ['finger', 'back'], world: pose(0.004, 0, grip + 0.06) });
  m.add('fixedPad', 'plate', { name: '固定指膠墊', material: 'rubber', design: { x: 0.002, y: 0.024, z: 0.03 }, on: ['fixedFinger', 'front'], world: pose(-0.0114, 0, grip + 0.06) });
  m.add('battery', 'lipo3s', { name: '電池', on: ['base', 'top'], world: pose(-0.115, -0.055, 0.006) });
  m.add('controller', 'esp32', { name: 'ESP32 控制板', on: ['base', 'top'], world: pose(-0.125, 0.05, 0.006) });
  m.add('adapter', 'busAdapter', { name: '伺服轉接板', on: ['base', 'top'], world: pose(-0.11, 0, 0.006) });
  m.add('reg', 'reg5', { name: '5 V 降壓板', on: ['base', 'top'], world: pose(-0.15, 0, 0.006) });
  m.add('block', 'plate', { name: '木塊', material: 'plywood', design: { x: 0.018, y: 0.025, z: 0.04 }, world: pose(0.14 * Math.SQRT1_2, -0.14 * Math.SQRT1_2, 0.02, basis([Math.SQRT1_2, -Math.SQRT1_2, 0], UP)) });
  m.doc.program = program;
  m.doc.trial = { ...DEFAULT_TRIAL, seconds: 20, needPass: true, maxTilt: 0 };
  return finish(m);
}
