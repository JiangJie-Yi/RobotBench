/** 審查 R-013：DRV8825／A4988 全步模式每相電流是設定值的 71%（相位表 45°），模型卻給 100% */
import { describe, expect, test } from 'vitest';
import { holdingAt, km, step, stepperInit, type StepperParams } from '../../src/core/models/stepper.ts';

const P: StepperParams = { steps: 200, R: 1.65, L: 3.2e-3, rated: 1.68, holding: 0.36, detent: 0, J: 5.4e-6, Vs: 12, I: 1, microsteps: 1 };

describe('R-013 全步模式的相電流', () => {
  test('靜止時每相電流 ≈ 0.707 × 設定電流（DRV8825 規格書 Table 3 step 1/2、Pololu 產品頁「about 70%」）', () => {
    let s = stepperInit(), ia = 0, ib = 0;
    for (let k = 0; k < 200; k++) { const o = step(P, s, { pulses: 0, enable: true, theta: 0, omega: 0 }, 1e-3); s = o.state; ia = o.ia; ib = o.ib; }
    expect(Math.abs(ia)).toBeCloseTo(0.707, 2);
    expect(Math.abs(ib)).toBeCloseTo(0.707, 2);
  });
  test('全步與細分的保持轉矩一樣（電流向量大小都是設定電流）', () => {
    expect(holdingAt(P)).toBeCloseTo(km(P) * P.I, 6);
  });
});

import { TYPES } from '../../src/core/doc.ts';
import { stepperFromSpec } from '../../src/core/models/stepper.ts';
describe('R-014 設定電流被悄悄夾到「不加散熱上限」', () => {
  test('DRV8825 設定 2.0 A（欄位允許到 2.2 A）時，模擬要用 2.0 A，讓驅動板的升溫模型決定會不會過熱關斷', () => {
    const v = (t: string) => Object.fromEntries(Object.entries(TYPES[t].spec).map(([k, p]) => [k, p.value]));
    expect(stepperFromSpec(v('nema17x38'), v('drv8825'), { Vs: 24, I: 2.0, microsteps: 16 }).I).toBeCloseTo(2.0, 6);
  });
});
