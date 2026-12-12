/** 審查 R-011：小問題 */
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { TYPES } from '../../src/core/doc.ts';
import { fromEuler, toEuler } from '../../src/core/math.ts';

describe('R-011 小問題', () => {
  test('a. toEuler 輸出要在 ±180° 內（輸入 −120, 90, 70 現在得到 yaw 190°）', () => {
    const e = toEuler(fromEuler([-120, 90, 70] as never));
    for (const x of e) expect(Math.abs(x)).toBeLessThanOrEqual(180 + 1e-9);
  });
  test('b. 引擎「簡化接線」說明寫「這些零件還沒有放進零件庫」，但零件庫已經有保險絲、繼電器、點火線圈等真實電氣零件', () => {
    const src = readFileSync(new URL('../../src/ui/Inspector.tsx', import.meta.url), 'utf8');
    const realParts = ['relay40', 'p65twg', 'etb60', 'haP2', 'atof5'].filter((k) => TYPES[k]);
    if (realParts.length) expect(src).not.toMatch(/這些零件與接法還沒有放進零件庫/);
  });
});

import { analyze } from '../../src/core/circuit.ts';
import { designChecks } from '../../src/core/checks.ts';
import { fromJson, placeAll, resolveAll, sanitizeDoc, toJson } from '../../src/core/doc.ts';
import { Maker, pose } from '../../src/core/maker.ts';
import { pinout } from '../../src/core/pinout.ts';
import { armDoc } from '../../src/examples/arm.ts';

describe('R-011 複驗', () => {
  test('e. 線接到不存在的腳位，設計檢查不能丟例外', () => {
    const m = new Maker('t');
    m.add('b', 'plate', { design: { x: 0.2, y: 0.2, z: 0.01 }, world: pose(0, 0, 0.005) });
    m.add('esp', 'esp32', { on: ['b', 'top'], world: pose(0.06, 0, 0.02) });
    m.add('reg', 'reg5', { on: ['b', 'top'], world: pose(-0.06, 0, 0.02) });
    m.wire(['reg.VOUT', 'esp.VIN']);
    const R = resolveAll(m.doc), P = placeAll(m.doc, R);
    expect(() => designChecks(m.doc, R, P, analyze(m.doc, R))).not.toThrow();
  });
  test('f. 零件 ID 是 2-YAW 時，產生的腳位設定是合法 Python 名稱', () => {
    const d = sanitizeDoc(armDoc());
    const sid = d.parts.find((p) => p.type.startsWith('sts'))!.id;
    const d2 = fromJson(toJson(d).split(`"${sid}`).join(`"2-${sid}`)), R = resolveAll(d2);
    const text = pinout(analyze(d2, R).circuit, R);
    for (const line of text.split('\n')) { const m = /^([^\s#=]+)\s*=/.exec(line); if (m) expect(m[1]).toMatch(/^[A-Za-z_]\w*$/); }
  });
});
