/** 審查 R-004：減速馬達折算到輸出軸後必須 kt ≤ ke（SI 單位），否則效率超過 100% */
import { expect, test } from 'vitest';
import { TYPES, resolve } from '../../src/core/doc.ts';
import { motorConstants } from '../../src/core/sim.ts';

const motors = Object.entries(TYPES).filter(([, t]) => ['dcmotor', 'pwmServo', 'busServo'].includes(t.device ?? ''));
test.each(motors.map(([k]) => k))('%s：kt ÷ ke ≤ 1.02', (k) => {
  const r = resolve({ id: 'x', type: k, name: 'x', pos: [0, 0, 0], rot: [1, 0, 0, 0], parent: null } as never, {});
  const c = motorConstants(r.s);
  expect(c.kt / c.ke).toBeLessThanOrEqual(1.02);
});
