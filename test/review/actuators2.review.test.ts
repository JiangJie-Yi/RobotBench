// 第三輪：actuators2.ts 規格書核對（R-015 ~ R-018）
import { describe, it, expect } from 'vitest';
import { ACTUATORS2 } from '../../src/core/parts/actuators2';

const P = ACTUATORS2 as Record<string, any>;
const pinIds = (k: string): string[] => (P[k].build({}) as { pins: { id?: string; name?: string }[] }).pins.map((p) => String(p.id ?? p.name));
const val = (k: string, s: string) => P[k].spec[s];

describe('R-015 步進驅動板缺 RST／SLP，實物預設不會動', () => {
  for (const k of ['drv8825', 'a4988']) {
    it(`${k}：有 RST、SLP 腳，或限制寫明假設已接高`, () => {
      const pins = pinIds(k), lim = String(P[k].limits);
      const ok = (pins.some((p) => /RST|RESET/.test(p)) && pins.some((p) => /SLP|SLEEP/.test(p))) || (/RST|RESET/.test(lim) && /SLP|SLEEP/.test(lim));
      expect(ok).toBe(true);
    });
  }
  it('a4988：限制不能寫「EN 沒接時板上下拉」（原廠沒這說法，A4988 ENABLE 無內部下拉）', () => {
    expect(String(P.a4988.limits)).not.toMatch(/沒接時板上下拉/);
  });
});

describe('R-016 驅動板重量原廠有寫，不該是 D', () => {
  it('drv8825 1.6 g（B，Pololu 2133/specs）', () => { expect(val('drv8825', 'mass').grade).toBe('B'); expect(val('drv8825', 'mass').value).toBeCloseTo(0.0016, 5); });
  it('a4988 1.3 g（B，Pololu 1182/specs）', () => { expect(val('a4988', 'mass').grade).toBe('B'); expect(val('a4988', 'mass').value).toBeCloseTo(0.0013, 5); });
});

describe('R-017 nema17x47（Pololu 1200）是六線馬達', () => {
  it('限制不能寫「四條線」而不提中心抽頭', () => {
    const lim = String(P.nema17x47.limits);
    expect(/四條線/.test(lim) && !/六|中心抽頭/.test(lim)).toBe(false);
  });
});

describe('R-018 小項', () => {
  it('rc50 名稱噸數要和 45 kN 一致（4.6 公噸或 5 美噸），不是 4.9 t', () => {
    expect(String(P.rc50.name)).not.toMatch(/4\.9\s*t/);
  });
});
