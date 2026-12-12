import { describe, expect, test } from 'vitest';
import { compile } from '../src/core/compile.ts';
import { placeAll, resolveAll, type Doc } from '../src/core/doc.ts';
import { ampacity, awgDiameter, harness, HARNESS_PARAMS, ohmsAt, ohmsPerMeter, wireKey } from '../src/core/harness.ts';
import { apply, len, sub } from '../src/core/math.ts';
import { routeAll } from '../src/core/routes.ts';
import { carDoc } from '../src/examples/car.ts';
import { EXAMPLES } from '../src/examples/index.ts';

const setup = (doc: Doc) => { const R = resolveAll(doc); return { doc, R, P: placeAll(doc, R) }; };

describe('線材計算', () => {
  test('AWG 直徑與電阻和公開表格一致', () => {
    // ASTM B258：22 AWG = 0.0253 in，10 AWG = 0.1019 in
    expect(awgDiameter(22) / 0.0254).toBeCloseTo(0.0253, 4);
    expect(awgDiameter(10) / 0.0254).toBeCloseTo(0.1019, 4);
    // PowerStream 表：22 AWG 16.14 Ω/1000 ft、20 AWG 10.15、18 AWG 6.385
    for (const [awg, perKft] of [[22, 16.14], [20, 10.15], [18, 6.385]]) expect(Math.abs(ohmsPerMeter(awg).value * 304.8 / perKft - 1)).toBeLessThan(0.005);
    expect(ohmsPerMeter(22).grade).toBe('C');
    expect(ampacity(22).value).toBe(7);
  });

  test('1 m 的 22 AWG 通過 1 A：來回壓降手算 0.1059 V', () => {
    // 手算：d = 0.005 × 92^(14/39) in = 0.025347 in = 0.64381 mm，A = π/4·d² = 0.32554 mm²
    // R = 0.017241 / 0.32554 = 0.052963 Ω/m（20 °C）；去回共 2 m × 1 A → 0.10593 V
    const dmm = 0.005 * 92 ** (14 / 39) * 25.4, area = Math.PI / 4 * dmm * dmm, r20 = (1 / 58) / area;
    expect(dmm).toBeCloseTo(0.6438, 3);
    expect(r20).toBeCloseTo(0.05296, 4);
    expect(2 * 1 * r20 * 1).toBeCloseTo(0.1059, 4);
    expect(2 * 1 * ohmsAt(22, 20) * 1).toBeCloseTo(0.1059, 4);
    // 60 °C 時電阻多 15.7%
    expect(ohmsAt(22, 60) / ohmsAt(22, 20)).toBeCloseTo(1 + 0.00393 * 40, 9);
  });

  test('指定線徑時壓降＝2·I·R(T)·L，線長＝直線距離×餘量', () => {
    const { doc, R, P } = setup(carDoc());
    doc.env.ambient = 20;
    const w = doc.wires.find((x) => x[0] === 'battery.+' && x[1] === 'driverL.VIN')!;
    const rows = harness(doc, R, P, { [wireKey(w)]: 1 }, { gauges: { [`${w[1]}|${w[0]}`]: 22 } });
    const row = rows.find((r) => r.wire === wireKey(w))!;
    expect(row.gauge).toBe('22 AWG');
    expect(row.amps).toBe(1);
    expect(row.est).toBe(false);
    const pin = (t: string) => { const [id, n] = t.split('.'); return apply(P.get(id)!.body, R.get(id)!.pins.find((p) => p.name === n)!.pos); };
    expect(row.lengthFrom).toBe('straight');
    expect(row.length).toBeCloseTo(len(sub(pin(w[0]), pin(w[1]))) * HARNESS_PARAMS.slackStraight.value, 12);
    const t = 20 + 30 * (1 / 7) ** 2;
    expect(row.drop).toBeCloseTo(2 * 1 * ohmsAt(22, t) * row.length, 12);
  });

  test('沒給 peak：電源線的電流＝下游額定值總和，並標成估計', () => {
    const { doc, R, P } = setup(carDoc());
    const rows = harness(doc, R, P), at = (a: string, b: string) => rows.find((r) => r.wire === `${a}|${b}`)!;
    const stall = R.get('motorL')!.s.stallCurrent;
    // 驅動板 VIN 線帶一顆馬達的堵轉電流；馬達線也是
    expect(at('battery.+', 'driverL.VIN').amps).toBeCloseTo(stall, 9);
    expect(at('driverL.OUTA', 'motorL.M1').amps).toBeCloseTo(stall, 9);
    expect(at('battery.+', 'driverL.VIN').est).toBe(true);
    // 地線回流＝VIN 的馬達電流＋VDD 的邏輯電流（VDD 由 3V3 供電，回流一樣走驅動板 GND）
    expect(at('battery.-', 'driverL.GND').amps).toBeCloseTo(at('battery.+', 'driverL.VIN').amps + HARNESS_PARAMS.logic.value, 6);
    // 降壓板輸入電流 < 輸出電流（降壓）
    expect(at('battery.+', 'regulator.VIN').amps).toBeGreaterThan(0);
    expect(at('battery.+', 'regulator.VIN').amps).toBeLessThan(at('regulator.VOUT', 'controller.5V').amps + at('regulator.VOUT', 'shifter.HV').amps + 2 * at('regulator.VOUT', 'motorL.VCC').amps);
    // 訊號線用假設電流
    expect(at('controller.IO21', 'imu.SDA').amps).toBe(HARNESS_PARAMS.signal.value);
    for (const r of rows) { expect(r.ok, r.wire + r.why.join()).toBe(true); expect(['26 AWG', '24 AWG', '22 AWG', '20 AWG', '18 AWG']).toContain(r.gauge); }
  });

  test('馬達的 peak 沿電源樹加到電池線', () => {
    const { doc, R, P } = setup(carDoc());
    const rows = harness(doc, R, P, { motorL: 2, motorR: 3 }), at = (a: string, b: string) => rows.find((r) => r.wire === `${a}|${b}`)!;
    expect(at('battery.+', 'driverL.VIN').amps).toBeCloseTo(2, 9);
    expect(at('battery.+', 'driverR.VIN').amps).toBeCloseTo(3, 9);
    expect(at('driverR.OUTB', 'motorR.M1').amps).toBe(3);
    expect(at('driverR.OUTB', 'motorR.M1').est).toBe(false);
    // 網路 peak：整個電池正極網路都用 20 A
    const net = harness(doc, R, P, { 'battery.+': 20 });
    expect(net.filter((r) => r.wire.startsWith('battery.+|')).every((r) => r.amps === 20)).toBe(true);
  });

  test('電流太大會換粗線；指定太細的線會不合格', () => {
    const { doc, R, P } = setup(carDoc());
    const w = 'battery.+|driverL.VIN';
    expect(harness(doc, R, P, { [w]: 30 }).find((r) => r.wire === w)!.gauge).toBe('14 AWG');
    const thin = harness(doc, R, P, { [w]: 30 }, { gauges: { [w]: 26 } }).find((r) => r.wire === w)!;
    expect(thin.ok).toBe(false);
    expect(thin.why.join()).toMatch(/載流量/);
    // 8 AWG 以上依 PowerStream 同一欄：8:73、6:101、4:135、2:181 A
    expect(harness(doc, R, P, { [w]: 100 }).find((r) => r.wire === w)!.gauge).toBe('6 AWG');
    const huge = harness(doc, R, P, { [w]: 300 }).find((r) => r.wire === w)!;
    expect(huge.gauge).toBe('2 AWG');
    expect(huge.ok).toBe(false);
  });

  test('有實際走線就用走線長度', () => {
    const { doc, R, P } = setup(carDoc());
    const routes = routeAll(doc, R, compile(doc, R)), rows = harness(doc, R, P, undefined, { routes });
    const routed = rows.filter((r) => r.lengthFrom === 'route');
    expect(routed.length).toBeGreaterThan(0);
    rows.forEach((r, i) => {
      const pts = routes[i]?.points;
      if (!pts) return;
      let s = 0; for (let k = 1; k < pts.length; k++) s += len(sub(pts[k], pts[k - 1]));
      expect(r.length).toBeCloseTo(s * HARNESS_PARAMS.slackRouted.value, 12);
    });
  });

  test.each(EXAMPLES.map((e) => [e.name, e] as const))('範例「%s」跑得完，數值有限', (_n, e) => {
    const { doc, R, P } = setup(e.make());
    const rows = harness(doc, R, P);
    expect(rows.length).toBe(doc.wires.length);
    for (const r of rows) for (const v of [r.length, r.drop, r.amps]) expect(Number.isFinite(v), r.wire).toBe(true);
  });
});
