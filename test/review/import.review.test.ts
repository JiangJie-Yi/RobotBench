/** 審查 R-007～R-009：匯入的 .robot.json 欄位不完整或亂值時 */
import { describe, expect, test } from 'vitest';
import { analyze } from '../../src/core/circuit.ts';
import { designChecks } from '../../src/core/checks.ts';
import { compile } from '../../src/core/compile.ts';
import { fromJson, placeAll, resolve, resolveAll, sanitizeDoc, toJson, type Doc } from '../../src/core/doc.ts';
import { makeRng } from '../../src/core/param.ts';
import { carDoc } from '../../src/examples/car.ts';

const base = () => JSON.parse(toJson(sanitizeDoc(carDoc())));
const load = (f: (x: any) => void): Doc => { const x = base(); f(x); return fromJson(JSON.stringify(x)); };
const pipeline = (d: Doc) => { const R = resolveAll(d), P = placeAll(d, R), a = analyze(d, R); designChecks(d, R, P, a); compile(d, R); };

describe('R-007 彈簧連結缺 k、c、rest：讀檔要擋下或補值，不能讓介面當掉', () => {
  test('讀入後跑 compile 不丟例外', () => {
    const d = load((x) => { x.links = [{ id: 'l1', kind: 'spring', a: { part: x.parts[0].id, frame: 'top' }, b: { part: x.parts[1].id, frame: 'top' } }]; });
    expect(() => pipeline(d)).not.toThrow();
  });
  test('連結 ID 重複只留一個', () => {
    const d = load((x) => { const a = x.parts[0].id; x.links = [{ id: 'l1', kind: 'gear', a, b: x.parts[1].id, belt: false }, { id: 'l1', kind: 'gear', a, b: x.parts[2].id, belt: false }]; });
    expect(new Set(d.links.map((l) => l.id)).size).toBe(d.links.length);
  });
});

describe('R-008 次要欄位壞掉不能讓整份檔案打不開（doc.ts 註解宣稱壞資料丟掉、不讓整份失效）', () => {
  const cases: [string, (x: any) => void][] = [
    ['allow 是物件', (x) => { x.allow = {}; }],
    ['allow 含 null', (x) => { x.allow = [null]; }],
    ['meshes 值是 null', (x) => { x.meshes = { m1: null }; }],
    ['poly 是字串', (x) => { x.parts[0].poly = 'abc'; }],
  ];
  test.each(cases)('%s', (_n, f) => { expect(() => pipeline(load(f))).not.toThrow(); });
});

describe('R-009 匯入值的範圍與型別', () => {
  test('覆寫的等級不是 A～D 時，公差抽樣的重量不能變成 NaN', () => {
    const d = sanitizeDoc(carDoc());
    const p = d.parts.find((q) => { const r = resolve(q); return r.type.material && !r.type.spec.mass; })!;
    const back = fromJson(toJson({ ...d, parts: d.parts.map((q) => (q.id === p.id ? { ...q, over: { mass: { value: 0.5, grade: 'Z' as never, source: 'x', date: 'x' } } } : q)) }));
    expect(Number.isFinite(resolve(back.parts.find((x) => x.id === p.id)!, {}, makeRng(1)).mass)).toBe(true);
  });
  test('trial.seconds 不是數字時改回預設', () => {
    const d = load((x) => { x.trial = { ...x.trial, seconds: 'abc' }; });
    expect(typeof d.trial.seconds).toBe('number');
  });
  test('fixed: "no" 不能被當成固定', () => {
    const d = load((x) => { x.parts[0].fixed = 'no'; });
    expect(!!d.parts[0].fixed).toBe(false);
  });
});
