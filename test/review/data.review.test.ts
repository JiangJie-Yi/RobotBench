/** 審查 R-010：數據等級、來源與標示（1:1 真實性） */
import { describe, expect, test } from 'vitest';
import { TYPES } from '../../src/core/doc.ts';
import { HARNESS_PARAMS } from '../../src/core/harness.ts';
import { STRENGTH } from '../../src/core/strength.ts';
import { COPPER } from '../../src/core/thermal.ts';

const spec = (type: string, key: string) => TYPES[type].spec[key];

describe('R-010 數據等級與標示', () => {
  test('a. STS3215 的 70 °C 保護引的是 C044 規格書（5–8.4 V、1:191 版），不是 12 V 1:345，不能標 B', () => {
    expect(spec('sts3215', 'tmax').grade).not.toBe('B');
  });
  test('b. EV14 0 280 158 038 的線圈電阻在規格書是「See variations」，12 Ω 只列給賽車版，不能標 B', () => {
    expect(spec('ev14', 'ohm').grade).not.toBe('B');
  });
  test('c. MX-5 倒檔 4.696 在所引的原廠規格表裡就有，應標 B 並引原廠', () => {
    const p = Object.values(TYPES).map((t) => t.spec.rev).find((x) => x && Math.abs(x.value - 4.696) < 1e-9)!;
    expect(p.grade).toBe('B');
  });
  test('d. 銅電阻溫度係數在 thermal.ts 與 harness.ts 同值同來源，等級要一致', () => {
    expect(HARNESS_PARAMS.alpha.grade).toBe(COPPER.grade);
  });
  test('e. 6061-T6 的 E 引 ASM/MatWeb（第三方資料庫），和其他手冊值一樣標 C', () => {
    expect((STRENGTH.al as { E: { grade: string } }).E.grade).toBe('C');
  });
  test('f. TPS7B6950 最低輸入電壓：規格書 100 mA 最大壓降 800 mV，不能用典型 450 mV 算出 5.45 V', () => {
    expect(spec('tps5v', 'minIn').value).toBeGreaterThanOrEqual(5.8);
  });
  test('g. VNLD5090 0.09 Ω 是 25 °C 最大值（典型 46 mΩ），標籤要寫明', () => {
    expect(spec('vnld5090', 'ron').label).toMatch(/最大/);
  });
  test('h. Ultra Motion A2：1200 N、0.356 m/s、197 mm 都是整個系列的「Up to」，不能同時成立（1200 × 0.356 ≈ 427 W），限制說明要寫明', () => {
    expect(TYPES.servoCyl.limits ?? '').toMatch(/up to|系列最大|不能同時/i);
  });
});
