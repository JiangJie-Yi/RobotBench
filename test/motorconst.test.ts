/** 減速馬達折算到輸出軸後，每安培扭力不能大於反電動勢常數（SI 單位相同），否則效率會超過 100% */
import { expect, test } from 'vitest';
import { TYPES, resolve } from '../src/core/doc.ts';
import { motorConstants } from '../src/core/sim.ts';

const motors = Object.keys(TYPES).filter((k) => ['dcmotor', 'pwmServo', 'busServo'].includes(TYPES[k].device ?? ''));
test.each(motors)('%s：每安培扭力 ≤ 反電動勢常數', (k) => {
  const r = resolve({ id: 'x', type: k, name: 'x', pos: [0, 0, 0], rot: [1, 0, 0, 0], parent: null } as never, {});
  const c = motorConstants(r.s);
  expect(c.kt / c.ke).toBeLessThanOrEqual(1.02);
});
