import { describe, expect, test } from 'vitest';
import { designChecks } from '../src/core/checks.ts';
import { analyze } from '../src/core/circuit.ts';
import { G } from '../src/core/compile.ts';
import { childrenOf, massOf, placeAll, resolveAll, subtree, TYPES, type Doc } from '../src/core/doc.ts';
import { actuatorLoads, climbAngle, groundShare, insight, LIMITS, reserveOf, runtimeOf, supportOf, tipAngle } from '../src/core/insight.ts';
import { Maker, pose } from '../src/core/maker.ts';
import { axisAngle } from '../src/core/math.ts';
import type { Override } from '../src/core/param.ts';
import { EXAMPLES } from '../src/examples/index.ts';
import { axisText, dirText, frameText, gradeText, PLAIN, plainOf } from '../src/ui/plain.ts';

const DEG = Math.PI / 180;
const run = (doc: Doc) => { const R = resolveAll(doc), P = placeAll(doc, R); return { R, P, items: insight(doc, R, P, designChecks(doc, R, P, analyze(doc, R))) }; };
/** 一塊放在地上的鋁塊 */
const block = (x: number, y: number, z: number) => { const m = new Maker('方塊'); m.add('b', 'plate', { design: { x, y, z }, world: pose(0, 0, z / 2) }); return m.doc; };

describe('傾倒角', () => {
  test('公式：重心高 h、半底寬 b，傾倒角 = atan(b / h)', () => {
    expect(tipAngle(0.05, 0.1)).toBeCloseTo(Math.atan(0.5), 12);
    expect(tipAngle(0.1, 0.1) / DEG).toBeCloseTo(45, 10);
    expect(tipAngle(-0.01, 0.1)).toBeLessThan(0);
  });
  test('方塊：重心在正中央，最弱的是窄邊', () => {
    const doc = block(0.2, 0.1, 0.4), R = resolveAll(doc), P = placeAll(doc, R), s = supportOf(doc, R, P, ['b']);
    expect(s.h).toBeCloseTo(0.2, 6); expect(s.b).toBeCloseTo(0.05, 6);
    expect(s.angle).toBeCloseTo(Math.atan(0.05 / 0.2), 6);
    expect(s.size[0]).toBeCloseTo(0.2, 6); expect(s.size[1]).toBeCloseTo(0.1, 6);
  });
  test('門檻：< 輪椅坡道要改、< 15° 要注意、其餘沒問題', () => {
    const tip = (doc: Doc) => run(doc).items.find((i) => i.kind === 'tip')!;
    // atan(0.05/0.05) = 45°
    expect(tip(block(0.1, 0.1, 0.1)).verdict).toBe('good');
    // atan(0.05/0.2) ≈ 14.0°，在 4.76° 和 15° 之間
    expect(tip(block(0.2, 0.1, 0.4)).verdict).toBe('watch');
    // atan(0.01/0.2) ≈ 2.9°，沒有慣性感測器
    const thin = tip(block(0.02, 0.02, 0.4));
    expect(thin.verdict).toBe('bad'); expect(thin.title).toContain('2.9°'); expect(thin.fix).toMatch(/加寬|降到/);
  });
  test('門檻數值與依據', () => {
    expect(LIMITS.ramp.value / DEG).toBeCloseTo(4.7636, 3); expect(LIMITS.ramp.grade).toBe('C'); expect(LIMITS.ramp.source).toContain('405.2');
    expect(LIMITS.tipGood.value / DEG).toBeCloseTo(15, 10);
    // 經驗值一律標成假設，並寫明理由
    for (const p of Object.values(LIMITS)) { expect(['C', 'D']).toContain(p.grade); if (p.grade === 'D') expect(p.note).toBeTruthy(); else expect(p.source).toBeTruthy(); }
    for (const k of ['tipGood', 'climbGood', 'reserve', 'runBad', 'runGood'] as const) expect(LIMITS[k].grade).toBe('D');
  });
});

describe('其他公式', () => {
  test('爬坡：m·g·sinθ = 輪緣推力', () => {
    expect(climbAngle(2 * G * Math.sin(10 * DEG), 2) / DEG).toBeCloseTo(10, 8);
    expect(climbAngle(1000, 1)).toBeCloseTo(Math.PI / 2, 12);
  });
  test('地面分攤：兩點用槓桿，三點以上力與力矩平衡', () => {
    const [a, b] = groundShare([[0, 0], [1, 0]], [0.25, 0], 10);
    expect(a).toBeCloseTo(7.5, 10); expect(b).toBeCloseTo(2.5, 10);
    const c: [number, number][] = [[0, 0], [1, 0], [0, 1], [1, 1]], F = groundShare(c, [0.3, 0.6], 10);
    expect(F.reduce((s, v) => s + v, 0)).toBeCloseTo(10, 8);
    expect(F.reduce((s, v, i) => s + v * c[i][0], 0)).toBeCloseTo(3, 8);
    expect(F.reduce((s, v, i) => s + v * c[i][1], 0)).toBeCloseTo(6, 8);
  });
  test('剩下的力氣與續航', () => {
    expect(reserveOf(0.7, 1)).toBeCloseTo(0.3, 12);
    expect(runtimeOf(1.76, 0.88)).toBeCloseTo(7200, 8);
  });
});

describe('馬達出力餘裕', () => {
  /** 鎖在世界上的自訂伺服，轉軸朝左右；輸出盤上接一根往前伸的鋁棒 */
  const lever = (over: Record<string, Override> = {}) => {
    const m = new Maker('懸臂');
    m.add('s', 'servo', { fixed: true, world: pose(0, 0, 0.2, axisAngle([1, 0, 0], -Math.PI / 2)), over });
    const horn = m.frame({ part: 's', frame: 'horn' }).pos;
    m.add('arm', 'rod', { design: { r: 0.004, h: 0.2 }, on: ['s', 'horn'], world: pose(0.1, horn[1] + 0.004, 0.2, axisAngle([0, 1, 0], Math.PI / 2)) });
    return m.doc;
  };
  const need = () => { const d = lever(), R = resolveAll(d), P = placeAll(d, R); return massOf(d, R, P, ['arm']).mass * G * 0.1; };
  const o = (value: number): Override => ({ value, grade: 'D', source: '測試', date: '2026-12-11' });
  const motor = (k: number) => { const d = lever({ torquePerAmp: o(k), friction: o(0) }); return run(d).items.filter((i) => i.kind === 'actuator'); };
  test('需要的扭力 = 重量 × 水平距離', () => {
    const d = lever(), R = resolveAll(d), P = placeAll(d, R), [l] = actuatorLoads(d, R, P, childrenOf(d, null).map((p) => subtree(d, p.id)));
    expect(l.need).toBeCloseTo(need(), 6);
    // 自訂伺服沒有額定扭力：用堵轉的一半
    expect(l.rated).toBe(false); expect(l.limit).toBeCloseTo(l.stall / 2, 10);
  });
  test('撐不住 → 要改；剩不到 30% → 要注意；其餘沒問題', () => {
    const n = need();
    // 堵轉 = 每安培扭力 × 20 A（自訂伺服的堵轉電流），可用 = 一半
    expect(motor(n / 40)[0].verdict).toBe('bad');
    const w = motor(n / 8)[0]; // 可用 = 1.25 n，剩 20%
    expect(w.verdict).toBe('watch'); expect(w.fix).toContain('kg·cm');
    const g = motor(n / 5); // 可用 = 2 n，剩 50%
    expect(g[0].verdict).toBe('good'); expect(g[0].why).toContain('50%');
  });
});

describe('四個範例', () => {
  const all = Object.fromEntries(EXAMPLES.map((e) => [e.id, run(e.make()).items]));
  test.each(EXAMPLES.map((e) => [e.name, e.id]))('%s：每一項都有判斷、原因、建議、依據', (_n, id) => {
    const items = all[id];
    expect(items.length).toBeGreaterThan(2);
    for (const i of items) { expect(i.why.length).toBeGreaterThan(5); expect(i.fix.length).toBeGreaterThan(2); expect(i.basis.length).toBeGreaterThan(5); }
    expect(items.some((i) => i.kind === 'mass')).toBe(true);
    // 要改的排最前面
    const rank = { bad: 0, watch: 1, good: 2 };
    expect(items.map((i) => rank[i.verdict])).toEqual([...items.map((i) => rank[i.verdict])].sort());
    expect(items.filter((i) => i.verdict === 'bad')).toEqual([]);
  });
  const tip = (id: string) => all[id].find((i) => i.kind === 'tip')!;
  test('平衡車只有輪子著地，要靠程式平衡', () => { expect(tip('car').verdict).toBe('watch'); expect(tip('car').why).toContain('慣性感測器'); expect(all.car.find((i) => i.kind === 'climb')!.verdict).toBe('good'); });
  test('人形腳底窄，要注意；腿的關節用地面反力算', () => {
    expect(tip('humanoid').verdict).toBe('watch');
    const d = EXAMPLES.find((e) => e.id === 'humanoid')!.make(), R = resolveAll(d), P = placeAll(d, R), L = actuatorLoads(d, R, P, childrenOf(d, null).map((p) => subtree(d, p.id)));
    expect(L.find((l) => l.id === 'kneeL')!.grounded).toBe(true); expect(L.find((l) => l.id === 'elbowL')!.grounded).toBe(false);
  });
  test('汽車很穩；手臂底座鎖住時照樣說明沒鎖的情況', () => { expect(tip('vehicle').verdict).toBe('good'); expect(tip('arm').why).toContain('鎖在世界上'); });
});

describe('白話', () => {
  test('接點、等級、方向', () => {
    expect(frameText('輸出中心', true)).toBe('轉動的正中心（裝在這裡會跟著轉）');
    expect(frameText('水平片上面')).toBe('平放那片的上面');
    expect(frameText('沒列到的名稱')).toBe('沒列到的名稱');
    expect((['A', 'B', 'C', 'D'] as const).map((g) => gradeText(g).word)).toEqual(['實測', '原廠', '推算', '假設']);
    for (const g of ['A', 'B', 'C', 'D'] as const) expect(gradeText(g).note.length).toBeGreaterThan(5);
    expect((['x', 'y', 'z'] as const).map(axisText)).toEqual(['前後', '左右', '上下']);
    expect(dirText([0, -1, 0.1])).toBe('左右');
  });
  test('每個零件都有白話說明，沒有座標術語', () => {
    for (const id of Object.keys(TYPES)) {
      expect(PLAIN[id]?.desc, id).toBeTruthy();
      const t = plainOf(id);
      expect(`${t.desc}${t.limits ?? ''}`, id).not.toMatch(/z ?=|軸向為|沿 z|undefined|NaN/);
      if (TYPES[id].limits) expect(t.limits, id).toBeTruthy();
    }
    expect(Object.keys(PLAIN).filter((k) => !(k in TYPES))).toEqual([]);
  });
});
