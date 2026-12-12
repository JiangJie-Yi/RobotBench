/** 審查 R-003：串聯的電池容量被加總，靜止續航高估 N 倍 */
import { expect, test } from 'vitest';
import { designChecks } from '../../src/core/checks.ts';
import { analyze } from '../../src/core/circuit.ts';
import { placeAll, resolveAll } from '../../src/core/doc.ts';
import { insight } from '../../src/core/insight.ts';
import { Maker, pose } from '../../src/core/maker.ts';

test('R-003 三顆 p45b 串聯：可用容量仍是一顆的 4.5 Ah × 0.8 = 3.6 Ah，不是 10.8 Ah', () => {
  const m = new Maker('串聯');
  m.add('b', 'plate', { design: { x: 0.2, y: 0.2, z: 0.01 }, world: pose(0, 0, 0.005) });
  for (const [i, y] of [[1, -0.05], [2, 0], [3, 0.05]] as const) m.add(`c${i}`, 'p45b', { on: ['b', 'top'], world: pose(0, y, 0.0208) });
  m.add('esp', 'esp32', { on: ['b', 'top'], world: pose(0.06, 0, 0.02) });
  m.add('reg', 'reg5', { on: ['b', 'top'], world: pose(-0.06, 0, 0.02) });
  const pc = resolveAll(m.doc).get('c1')!.pins, plus = pc.find((p) => p.role === 'source')!.name, minus = pc.find((p) => p.role === 'gnd')!.name;
  m.wire([`c1.${plus}`, `c2.${minus}`], [`c2.${plus}`, `c3.${minus}`], [`c3.${plus}`, 'reg.VIN'], [`c1.${minus}`, 'reg.GND'], ['reg.VOUT', 'esp.5V'], ['reg.GND', 'esp.GND1']);
  const R = resolveAll(m.doc), P = placeAll(m.doc, R), a = analyze(m.doc, R);
  expect(Object.values(a.circuit.feeds as Record<string, { batteries?: string[] }>).map((f) => f.batteries?.length ?? 0)).toContain(3); // 電路分析確認是串聯
  const bat = insight(m.doc, R, P, designChecks(m.doc, R, P, a)).find((i) => i.kind === 'battery')!;
  const ah = Number(/可用 ([\d.]+) Ah/.exec(bat.why)![1]);
  expect(ah).toBeCloseTo(3.6, 2);
});
