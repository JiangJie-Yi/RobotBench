/** 審查 R-001：平衡車四根支柱撐同一片板，強度表只讓第一根承重，其他三根 0 MPa */
import { describe, expect, test } from 'vitest';
import { placeAll, resolveAll } from '../../src/core/doc.ts';
import { strengthReport } from '../../src/core/strength.ts';
import { carDoc } from '../../src/examples/car.ts';

describe('R-001 多根支柱共同撐一片板', () => {
  const doc = carDoc(), R = resolveAll(doc), P = placeAll(doc, R);
  const items = strengthReport(doc, R, P).filter((it) => /層支柱/.test(it.name));
  test('四根支柱不是全部略過時，受力應該差不多（最大／最小 < 3），不能一根 11 MPa、三根 0', () => {
    const ok = items.filter((it) => it.ok) as Extract<(typeof items)[number], { ok: true }>[];
    if (!ok.length) return; // 全部列為超靜定略過，也算合理
    const eq = ok.map((it) => it.eq);
    expect(Math.min(...eq)).toBeGreaterThan(Math.max(...eq) / 3);
  });
  test('直立支柱主要是軸向受壓：上層約 0.5 kg 由 4 根分擔，每根應力應在 1 MPa 以下', () => {
    for (const it of items) if (it.ok) expect(it.eq).toBeLessThan(1e6);
  });
});
