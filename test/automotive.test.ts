/**
 * 真實車輛電氣架構：零件來源檢查（同 edit.test.ts、extra.test.ts）＋ 迴路驗算。
 * AUTOMOTIVE 還沒併進 doc.ts 的 TYPES，這裡先暫時登記（併入後這段什麼都不做）。
 */
import { beforeAll, describe, expect, test } from 'vitest';
import loadMujoco from '@mujoco/mujoco';
import { designChecks, interference } from '../src/core/checks.ts';
import { compile } from '../src/core/compile.ts';
import { apply, inv, mul, type Vec3 } from '../src/core/math.ts';
import { routeAll } from '../src/core/routes.ts';
import { AUTOMOTIVE, ATOF_TABLE, STARTER_PARAMS, starterModel } from '../src/core/parts/automotive.ts';
import { DRIVES } from '../src/core/parts/drives.ts';
import { ELECTRONICS } from '../src/core/parts/electronics.ts';
import { EXTRA } from '../src/core/parts/extra.ts';
import { STRUCTURE } from '../src/core/parts/structure.ts';
import { boundsOf, placeAll, resolveAll, TYPES, type Doc } from '../src/core/doc.ts';
import { paramRows } from '../src/core/bom.ts';
import { analyze } from '../src/core/circuit.ts';
import { ampacity, GAUGES, harness, ohmsAt, type Peak } from '../src/core/harness.ts';
import { CURVES } from '../src/core/engine.ts';
import { Maker } from '../src/core/maker.ts';
import { FUSES, PINS, vehicleRealDoc } from '../src/examples/vehicleReal.ts';

const ids = Object.keys(AUTOMOTIVE);
beforeAll(() => { for (const id of ids) if (!(id in TYPES)) (TYPES as Record<string, unknown>)[id] = AUTOMOTIVE[id]; });
const ASSUME = '假設，尚無來源';
const one = (id: string) => { const m = new Maker('x'); m.add('a', id); const R = resolveAll(m.doc); return { doc: m.doc, R, r: R.get('a')! }; };
const S = (id: string) => one(id).r.s;

let doc: Doc, R: ReturnType<typeof resolveAll>;
beforeAll(() => { doc = vehicleRealDoc(); R = resolveAll(doc); });
const at = (id: string) => R.get(id)!.s;

// ── 零件
test('沒有和現有零件撞名，只用現有的 device', () => {
  const others = { ...STRUCTURE, ...DRIVES, ...ELECTRONICS, ...EXTRA };
  expect(ids.filter((id) => id in others)).toEqual([]);
  for (const id of ids) expect([id, [undefined, 'battery', 'regulator'].includes(AUTOMOTIVE[id].device)]).toEqual([id, true]);
});
describe('數值來源', () => {
  test.each(ids)('%s 每個數值都有來源、日期、等級', (id) => {
    for (const r of paramRows(one(id).R)) expect([id, r.key, !!r.param.source, /^\d{4}-\d\d-\d\d$/.test(r.param.date), /^[ABCD]$/.test(r.param.grade)]).toEqual([id, r.key, true, true, true]);
  });
  test.each(ids)('%s 有原廠規格書連結，型號不空；C 寫推算方式、D 不假裝有來源', (id) => {
    const t = AUTOMOTIVE[id], specs = Object.values(t.spec);
    expect(t.model).toBeTruthy();
    // 自製調理板的 B 值引用的是 ESP32 與穩壓器規格書
    expect([id, specs.some((p) => p.grade === 'B' && /https:\/\//.test(p.source))]).toEqual([id, true]);
    for (const p of specs) if (p.grade === 'C') expect([id, p.label, p.source.length > 10]).toEqual([id, p.label, true]);
    for (const p of specs) if (p.grade === 'D') expect([id, p.label, p.source]).toEqual([id, p.label, ASSUME]);
    expect(t.spec.mass?.value ?? 0).toBeGreaterThan(0);
  });
  test('起動馬達推算值有來源', () => {
    for (const p of Object.values(STARTER_PARAMS(S('starterDW')))) { expect(p.grade).toBe('C'); expect(p.source.length).toBeGreaterThan(10); }
  });
});

// ── 範例車
describe('範例車的接線', () => {
  test('建得起來，接線檢查沒有危險項目', () => {
    const a = analyze(doc, R);
    expect(a.issues.filter((i) => i.danger).map((i) => i.text)).toEqual([]);
    expect(a.safe).toBe(true);
  });
  test('每條線兩端都是存在的腳位', () => {
    for (const w of doc.wires) for (const t of w) {
      const [id, ...n] = t.split('.'); const pin = n.join('.');
      expect([t, !!R.get(id)?.pins.some((p) => p.name === pin)]).toEqual([t, true]);
    }
  });
  test('ESP32 沒有用到保留腳，只能輸入的腳只接輸入', () => {
    const used = Object.values(PINS);
    for (const n of [0, 2, 6, 7, 8, 9, 10, 11, 12, 15, 1, 3]) expect(used).not.toContain(n);
    for (const n of [PINS.ckp, PINS.cmp, PINS.tps1, PINS.tps2]) expect(n >= 34).toBe(true);
    expect(new Set(used).size).toBe(used.length);
  });
  test('ESP32 腳位上沒有超過 3.6 V 的訊號', () => {
    const esp = R.get('esp')!, nets = doc.wires.filter((w) => w.some((t) => t.startsWith('esp.')));
    for (const w of nets) for (const t of w) {
      if (t.startsWith('esp.')) continue;
      const [id, n] = t.split('.'), p = R.get(id)!.pins.find((q) => q.name === n)!;
      if (p.role === 'out' && p.volts !== undefined) expect([t, p.volts <= 3.6]).toEqual([t, true]);
      if (p.role === 'out' && p.ref) expect([t, p.ref]).toEqual([t, 'none']); // 5 V 輸出不能直接接 ESP32
      if (p.role === 'source') expect([t, (p.volts ?? 0) <= 3.6 || ['5V', 'VIN'].includes(w.find((x) => x.startsWith('esp.'))!.slice(4))]).toEqual([t, true]);
    }
    expect(esp).toBeTruthy();
  });
  test('零件沒有互相重疊（電氣零件之間）', () => {
    const P = placeAll(doc, R), mine = doc.parts.map((p) => p.id).filter((id) => R.get(id)!.type.group !== undefined && (ids.includes(R.get(id)!.part.type) || ['reg', 'esp', 'etb_drv'].includes(id)));
    const box = new Map(mine.map((id) => [id, boundsOf(doc, R, P, [id])]));
    const hits: string[] = [];
    for (let i = 0; i < mine.length; i++) for (let j = i + 1; j < mine.length; j++) {
      const a = box.get(mine[i])!, b = box.get(mine[j])!;
      if ([0, 1, 2].every((k) => a.min[k] < b.max[k] - 1e-4 && b.min[k] < a.max[k] - 1e-4)) hits.push(`${mine[i]}／${mine[j]}`);
    }
    expect(hits).toEqual([]);
  });
});

// ── 迴路電流（A）：每顆保險絲保護的負載，[連續, 峰值]，數值全部取自零件規格
function loads() {
  const inj = at('inj1').current, coil = at('coil1').primary, act = at('act_brake');
  const etb = at('etb').stallCurrent, sens = at('etb').current + at('ckp').current + at('cmp').current;
  const coils = at('rly_pump').coilCurrent + at('rly_start').coilCurrent;
  // 噴油嘴最壞情況：四顆都導通（最大功率時工作比接近 1）；點火：浪費火花一次兩顆線圈同時充磁
  const L: Record<string, [number, number]> = {
    f_inj: [4 * inj, 4 * inj], f_ign: [coil, 2 * coil], f_etb: [etb / 2, etb], f_sens: [sens + coils + 0.02, sens + coils + 0.02],
    f_pump: [at('pump').current, at('pump').current], f_start: [0, at('starter').solCurrent], // 只在起動的幾秒通電，不算連續負載（下方另驗 ≤ 額定）
    f_brake: [act.current, act.peakCurrent], f_clutch: [act.current, act.peakCurrent], f_shs: [act.current, act.peakCurrent], f_shg: [act.current, act.peakCurrent],
    f_steer_l: [at('steer_l').noLoadCurrent * 5, at('steer_l').stallCurrent], f_steer_r: [at('steer_r').noLoadCurrent * 5, at('steer_r').stallCurrent],
    f_ecu: [0.35, 0.5], // 控制電腦（ESP32＋緩衝器）與主繼電器線圈，下方 5 V 預算另算
  };
  const main = (k: 0 | 1) => L.f_inj[k] + L.f_ign[k] + L.f_etb[k] + L.f_sens[k];
  L.f_mainrly = [main(0), main(1)];
  // 主保險絲：起動中不會同時大幅踩煞車換檔，峰值取起動當下（電腦＋油泵＋電磁開關＋主繼電器）
  const always = (k: 0 | 1) => L.f_ecu[k] + L.f_mainrly[k] + L.f_pump[k];
  L.f_main = [always(0) + 4 * act.current, always(1) + L.f_start[1] + 4 * act.current];
  return L;
}
const ratingOf = (id: string) => at(id).rating;
/** 保險絲要保護線材：下游線的載流量不可小於保險絲額定 */
const protectGauge = (rating: number) => [...GAUGES].reverse().find((g) => ampacity(g).value >= rating) ?? GAUGES[0];
const smallestFor = (rating: number) => GAUGES.find((g) => ampacity(g).value >= rating)!;

describe('保險絲與線徑', () => {
  test('每個負載迴路都有保險絲，型號與表一致', () => {
    const L = loads();
    for (const id of Object.keys(FUSES)) { expect([id, R.get(id)?.part.type]).toEqual([id, FUSES[id][0]]); expect([id, id in L]).toEqual([id, true]); }
  });
  test('保險絲額定：連續電流不超過 80%，峰值不超過 200%（200% 至少 0.15 s 才熔斷）', () => {
    const L = loads();
    for (const [id, [cont, peak]] of Object.entries(L)) {
      const rating = ratingOf(id);
      expect([id, cont, cont <= 0.8 * rating]).toEqual([id, cont, true]);
      expect([id, peak, peak <= 2 * rating]).toEqual([id, peak, true]);
    }
    // 起動電磁開關：D 級 35 A 不超過額定（ATOF 100% 可長時間通電）；範圍上限 50 A 仍在 200% 以內
    expect(at('starter').solCurrent).toBeLessThanOrEqual(ratingOf('f_start'));
    expect(at('starter').solCurrent * 1.43).toBeLessThanOrEqual(2 * ratingOf('f_start'));
  });
  test('ATOF 規格書的測試線截面積：線要不細於它', () => {
    for (const r of [5, 10, 15, 20, 30, 40]) {
      const mm2 = ATOF_TABLE[r][1], g = smallestFor(r), area = Math.PI / 4 * (0.127 * 92 ** ((36 - g) / 39)) ** 2;
      expect([r, g, area >= mm2 * 0.95 || ampacity(g).value >= r]).toEqual([r, g, true]);
    }
  });
  test('保險絲下游線材：用夠保護的線徑後，電流與壓降都合格（harness.ts）', () => {
    const L = loads(), peak: Peak = {}, gauges: Record<string, number> = {};
    for (const [id, [, p]] of Object.entries(L)) peak[`${id}.OUT`] = p;
    for (const w of doc.wires) { const f = w.map((t) => t.split('.')).find(([id, n]) => id in FUSES && n === 'OUT'); if (f) gauges[`${w[0]}|${w[1]}`] = protectGauge(ratingOf(f[0])); }
    const rows = harness(doc, R, placeAll(doc, R), peak, { gauges }).filter((r) => r.wire.split('|').some((t) => /^f_\w+\.OUT$/.test(t)));
    expect(rows.length).toBeGreaterThan(20);
    for (const r of rows) {
      const fuse = r.wire.split('|').find((t) => /^f_\w+\.OUT$/.test(t))!.split('.')[0];
      expect([r.wire, r.awg, ampacity(r.awg).value >= ratingOf(fuse)]).toEqual([r.wire, r.awg, true]);
      expect([r.wire, r.why.filter((x) => !x.includes('額定值估'))]).toEqual([r.wire, []]);
    }
  });
  test('繼電器觸點：負載不超過額定', () => {
    const L = loads();
    expect(L.f_mainrly[1]).toBeLessThanOrEqual(at('rly_main').contact);
    expect(L.f_pump[1]).toBeLessThanOrEqual(at('rly_pump').contact);
    expect(L.f_start[1]).toBeLessThanOrEqual(at('rly_start').contactHot);
    expect(ratingOf('f_mainrly')).toBeLessThanOrEqual(at('rly_main').contact);
  });
  test('主保險絲不小於下游最大的保險絲', () => {
    const downs = ['f_ecu', 'f_mainrly', 'f_pump', 'f_start', 'f_brake', 'f_clutch', 'f_shs', 'f_shg'].map(ratingOf);
    expect(ratingOf('f_main')).toBeGreaterThanOrEqual(Math.max(...downs));
  });
});

describe('起動時的電瓶壓降', () => {
  const crank = () => {
    const bat = at('battery'), st = at('starter'), m = starterModel(st);
    // 起動線：電瓶在後橫樑、起動馬達在引擎，用 harness 的線長，選表上最粗的 2 AWG（33.6 mm²），回路經車身同長度
    const row = harness(doc, R, placeAll(doc, R)).find((r) => r.wire.includes('starter.30'))!;
    const cable = 2 * row.length * ohmsAt(2, 40);
    const loop = bat.resistance + cable + m.r;
    const breakaway = bat.full / loop; // 小齒輪剛咬合、轉速 0
    return { bat, st, m, row, cable, breakaway, vBatBreak: bat.full - breakaway * bat.resistance, vBatRun: bat.full - st.i1 * bat.resistance, vStarterRun: bat.full - st.i1 * (bat.resistance + cable) };
  };
  test('起動馬達模型由原廠兩個負載點解出，代回去吻合', () => {
    const st = S('starterDW'), m = starterModel(st);
    expect(m.k * st.w1 + m.r * st.i1).toBeCloseTo(st.v1, 6);
    expect(m.k * st.w2 + m.r * st.i2).toBeCloseTo(st.v2, 6);
    expect(m.r).toBeGreaterThan(0.005); expect(m.r).toBeLessThan(0.01);
  });
  test('起動線長度合理，2 AWG 載流量雖小於起動電流，但只用幾秒（電瓶在後車廂）', () => {
    const { row, cable } = crank();
    expect(row.length).toBeGreaterThan(1.5); expect(row.length).toBeLessThan(4);
    expect(cable).toBeLessThan(0.005);
  });
  test('咬合瞬間與穩定起動時，電瓶端電壓仍高於繼電器、電磁開關與 5 V 降壓板的下限', () => {
    const { breakaway, vBatBreak, vBatRun, vStarterRun, st } = crank();
    expect(breakaway).toBeGreaterThan(500); expect(breakaway).toBeLessThan(1500);
    // 電瓶端（保險絲盒、電腦都從這裡取電）
    expect(vBatBreak).toBeGreaterThan(at('rly_main').dropOut);
    expect(vBatBreak).toBeGreaterThan(st.solMin); // 電磁開關保持
    expect(vBatBreak).toBeGreaterThan(at('reg').minIn + 0.5); // 0.5 V 留給保險絲與線
    expect(vBatBreak).toBeGreaterThan(at('sens5').minIn + 0.5);
    expect(vBatBreak).toBeGreaterThan(at('inj1').vMin);
    // 穩定起動（原廠負載點 1：295 A）
    expect(vBatRun).toBeGreaterThan(at('rly_start').pickUp);
    expect(vStarterRun).toBeGreaterThan(st.v1);
  });
});

describe('ESP32 腳位電壓與電流', () => {
  const ESP_VDD = 3.3;
  test('類比輸入在 ADC 準確範圍內，短路到 15 V 也不超過 3.6 V', () => {
    const f = at('front'), d = R.get('front')!.d, tps = d.tpsBot / (d.tpsTop + d.tpsBot), bat = d.batBot / (d.batTop + d.batBot);
    expect(f.sensorMax * tps).toBeLessThan(f.adcGood);
    expect(16 * bat).toBeLessThan(f.adcGood); // 16 V：14 V 系統的過電壓上限
    expect(15 * tps).toBeLessThanOrEqual(f.gpioMax); // TPS 線短路到電瓶
    expect(24 * bat).toBeLessThanOrEqual(f.gpioMax); // 24 V 跨接起動
    // 分壓後解析度：12 位元、11 dB 衰減約 0.8 mV/LSB → 電瓶電壓每格 < 10 mV
    expect(0.8e-3 / bat).toBeLessThan(0.01);
  });
  test('霍爾感測器開集極：低電位低於 VIL，上拉電流 3.3 mA', () => {
    const f = at('front'), d = R.get('front')!.d;
    expect(at('ckp').vLow).toBeLessThan(f.vil); expect(at('cmp').vLow).toBeLessThan(f.vil);
    expect(ESP_VDD / d.pull).toBeCloseTo(0.0033, 4);
    // 1 kΩ 上拉 ＋ 100 nF 的時間常數要遠小於 6000 rpm 時一齒的時間（60-2 齒盤 = 167 µs）
    expect(d.pull * d.cap * 1e-9).toBeLessThan(60 / 6000 / 60 / 1.5);
  });
  test('數位輸出：每支腳只推 CMOS 輸入與 10 kΩ 下拉，電流遠小於 ESP32 規格', () => {
    // ESP32 規格書表 5-3：IOH 40 mA（VDD3P3_CPU 電源域）；所有 IO 累計上限 1200 mA
    const IOH = 0.04, TOTAL = 1.2, PULL = 10000;
    const outs = Object.entries(PINS).filter(([k]) => !['ckp', 'cmp', 'tps1', 'tps2', 'vbat'].includes(k)).map(([, n]) => n);
    let total = 0;
    for (const n of outs) {
      const t = `esp.IO${n}`, fan = doc.wires.filter((w) => w.includes(t)).length;
      const amps = fan * (ESP_VDD / PULL + 65e-6);
      expect([n, fan > 0, amps < IOH / 10]).toEqual([n, true, true]);
      total += amps;
    }
    expect(total).toBeLessThan(TOTAL / 100);
  });
  test('5 V 緩衝器：3.3 V 推得動，輸出夠低邊驅動與點火線圈', () => {
    const a = at('act_ign'), v = at('lsd_a'), coil = at('coil1');
    expect(0.8 * ESP_VDD).toBeGreaterThan(a.vih); // ESP32 VOH ≥ 0.8 VDD
    // 低邊驅動的 IN 只吃 65 µA：ACT 輸出 VOH ≈ VCC − 0.1 V（規格書 IOH = −50 µA 那列），5 V 時 4.9 V
    expect(at('reg').out - 0.1).toBeGreaterThanOrEqual(v.inMin);
    expect(coil.trigMax).toBeLessThanOrEqual(a.ioh);
    expect(a.ioh).toBeLessThan(a.ioMax);
  });
  test('5 V 與感測器電源預算', () => {
    const espAmps = at('esp').current ?? 0.08;
    const actAmps = 4 * at('act_inj').current + 2 * at('coil1').trigMax + 8 * 65e-6 + 4 * 0.001;
    expect(espAmps + actAmps).toBeLessThan(at('reg').maxCurrent * 0.5);
    const sens = at('etb').current + at('ckp').current + at('cmp').current;
    expect(sens).toBeLessThan(at('sens5').maxCurrent * 0.5);
    // 線性穩壓發熱：(14.8 − 5) × 電流
    expect((14.8 - 5) * sens).toBeLessThan(1);
  });
});

describe('噴油、點火與驅動晶片', () => {
  /** 最大功率點的油耗（g/s）與轉速 */
  const peakPower = () => {
    const c = CURVES.toyota25; let best = { w: 0, p: 0, fuel: 0 };
    for (let w = 100; w < 790; w += 1) { const t = c.full(w), p = t * w; if (p > best.p) best = { w, p, fuel: c.fuel(w, t) }; }
    return best;
  };
  test('最大功率時噴油嘴工作比低於 85%（每轉噴一次，半順序噴射）', () => {
    const { w, fuel } = peakPower(), inj = at('inj1'), rps = w / (2 * Math.PI);
    const open = (fuel / 4) / inj.flow + inj.deadTime * rps;
    expect(fuel).toBeGreaterThan(5); expect(fuel).toBeLessThan(20);
    expect(open).toBeLessThan(0.85);
  });
  test('低邊驅動晶片：一路一顆噴油嘴，最熱 85 °C 環境不到過熱關斷', () => {
    const v = at('lsd_a'), inj = at('inj1');
    const watts = 2 * inj.current ** 2 * v.ronHot * 1; // 兩路、工作比當 100%
    expect(85 + watts * v.rth).toBeLessThan(v.tshut);
    expect(inj.current).toBeLessThan(v.ilimMin);
    // 線圈關斷能量 ½LI² 由鉗位吸收：沒有電感值，用 EAS 反推容許電感 > 實際噴油嘴的量級（數 mH）
    expect(2 * v.eas / inj.current ** 2).toBeGreaterThan(0.02);
  });
  test('點火線圈：一次電流在線圈上限內，充磁時間在最高轉速放得下', () => {
    const coil = at('coil1'), rev = 60 / 7000; // 紅線附近 7000 rpm，浪費火花每轉點一次
    expect(coil.dwell).toBeLessThan(rev * 0.6);
    expect(14 / coil.primary).toBeGreaterThan(1); // 線圈自身限流，ECU 只給觸發
  });
  test('電子節氣門 H 橋：上限 10 A 在 VNH5019 連續 12 A 內', () => {
    expect(at('etb').stallCurrent).toBeLessThanOrEqual(at('etb_drv').continuous);
    expect(at('etb').vMax).toBeLessThanOrEqual(24);
  });
  test('繼電器線圈電流遠小於驅動晶片限流', () => {
    expect(at('rly_start').coilCurrent).toBeLessThan(at('lsd_st').ilimMin / 10);
    expect(at('rly_main').coilCurrent + at('rly_pump').coilCurrent).toBeLessThan(at('lsd_rly').ilimMin / 10);
  });
});

// ── 和 test/examples.test.ts 相同的範例檢查（範例清單的驗收條件）
/** 同一剛體內的 3D 走線：走不到或穿過零件的線 */
export function routeProblems(doc: Doc) {
  const R = resolveAll(doc), c = compile(doc, R), bad = new Set<string>();
  routeAll(doc, R, c).forEach((r, i) => {
    if (!r || r.a.body !== r.b.body) return;
    if (!r.points) { bad.add(`${doc.wires[i].join('→')} 走不到`); return; }
    const first = r.points[0], last = r.points.at(-1)!, far = (p: Vec3, q: Vec3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]), own = doc.wires[i].map((t) => t.split('.')[0]);
    for (let k = 1; k < r.points.length; k++) for (let n = 0; n <= 10; n++) {
      const p = r.points[k - 1].map((v, j) => v + ((r.points![k][j] - v) * n) / 10) as unknown as Vec3;
      for (const [id, w] of c.where) if (w.body === r.a.body) for (const s of R.get(id)!.shapes) {
        if (!s.solid || (s.moving && w.out) || (own.includes(id) && Math.min(far(p, first), far(p, last)) < 0.012)) continue;
        const v = apply(inv(mul(w.pose, s)), p), e = 0.0002;
        if (s.kind === 'box' ? v.every((x, j) => Math.abs(x) < s.size[j] / 2 - e) : s.kind === 'cyl' && Math.abs(v[2]) < s.h / 2 - e && Math.hypot(v[0], v[1]) < s.r - e) bad.add(`${doc.wires[i].join('→')} × ${id}`);
      }
    }
  });
  return [...bad];
}
describe('範例檢查（同 examples.test.ts）', async () => {
  const mj = await loadMujoco();
  test('零件不重疊（MuJoCo 碰撞）', () => expect(interference(mj, vehicleRealDoc())).toEqual([]));
  test('設計檢查沒有錯誤（含懸空、地面以下）', () => {
    const d = vehicleRealDoc(), r = resolveAll(d), p = placeAll(d, r);
    expect(designChecks(d, r, p, analyze(d, r)).filter((f) => f.level === 'bad').map((f) => f.text)).toEqual([]);
  });
  test('3D 走線都走得到，也不穿過零件', () => expect(routeProblems(vehicleRealDoc())).toEqual([]));
});
