/** 審查 R-012：料件工坊可以用資料定義 stepper／bldc，但沒有規定必填規格，缺值會讓模擬變成 NaN */
import { describe, expect, test } from 'vitest';
import { DEVICE_SPEC, exportPart, validatePart } from '../../src/core/partSchema.ts';
import { step, stepperFromSpec, stepperInit } from '../../src/core/models/stepper.ts';
import { TYPES } from '../../src/core/doc.ts';


describe('R-012 新裝置種類的必填規格', () => {
  test.each(['stepper', 'stepDriver', 'bldc', 'esc'])('%s 在 DEVICE_SPEC 有必填清單', (dev) => {
    expect(DEVICE_SPEC[dev]).toBeDefined();
  });
  test.each([['nema17x38', ['inductance', 'steps', 'holding', 'resistance']], ['mn3110', ['kv', 'resistance', 'polePairs']]] as const)('把內建 %s 匯出成自訂零件、刪掉電氣規格後，不能通過檢查', (type, drop) => {
    const j = JSON.parse(JSON.stringify(exportPart(type, TYPES[type]).json));
    j.id = `u_${type}_copy`;
    for (const k of drop) delete j.spec[k];
    expect(validatePart(j).ok).toBe(false);
  });
  test('證據：缺電感、步數的步進馬達，接上內建 DRV8825 後模型輸出 NaN', () => {
    const drv = Object.fromEntries(Object.entries(TYPES.drv8825.spec).map(([k, p]) => [k, p.value]));
    const p = stepperFromSpec({ mass: 0.3, rated: 1 } as Record<string, number>, drv, { Vs: 12, microsteps: 16 });
    const out = step(p, stepperInit(), { pulses: 10, enable: true, theta: 0, omega: 0 }, 0.002);
    expect(Number.isFinite(out.current) && Number.isFinite(out.torque)).toBe(true);
  });
});
