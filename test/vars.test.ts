import { describe, expect, test } from 'vitest';
import loadMujoco from '@mujoco/mujoco';
import { designChecks, interference } from '../src/core/checks.ts';
import { analyze } from '../src/core/circuit.ts';
import { boundsOf, partById, placeAll, resolveAll, subtree, type Doc } from '../src/core/doc.ts';
import { Maker, pose } from '../src/core/maker.ts';
import { applyVars, bind, evaluate, ExprError, fieldOf, fieldsOf, getVars, pairSubtrees, parse, refs, renameVar, sanitizeVars, solveVars, UNITS, type Mirror, type Value, type Var, type VarFields } from '../src/core/vars.ts';
import { humanoidDoc } from '../src/examples/humanoid.ts';

type VD = Doc & VarFields;
const mm = UNITS.mm, none = UNITS[''];
const calc = (s: string, u = none, vars: Record<string, Value> = {}) => evaluate(parse(s), u, (n) => { if (!Object.hasOwn(vars, n)) throw new ExprError(`沒有叫「${n}」的變數`); return vars[n]; });
const fails = (s: string, re: RegExp) => expect(() => calc(s)).toThrow(re);

describe('解析器', () => {
  test('四則、優先順序、括號、正負號', () => {
    expect(calc('1 + 2 * 3')).toBe(7);
    expect(calc('(1 + 2) * 3')).toBe(9);
    expect(calc('10 - 4 - 3')).toBe(3);
    expect(calc('12 / 3 / 2')).toBe(2);
    expect(calc('-2 * -3')).toBe(6);
    expect(calc('+5 - -5')).toBe(10);
    expect(calc('.5 + 1.25')).toBe(1.75);
    expect(calc('2e3 / 1E-3')).toBe(2e6);
  });
  test('函數：min、max、sqrt、sin、cos（角度用度）', () => {
    expect(calc('min(3, 1, 2)')).toBe(1);
    expect(calc('max(3, 1 + 9, 2)')).toBe(10);
    expect(calc('sqrt(3*3 + 4*4)')).toBe(5);
    expect(calc('sin(30)')).toBeCloseTo(0.5, 12);
    expect(calc('cos(60deg)')).toBeCloseTo(0.5, 12);
    expect(calc('sin(0.5rad)')).toBeCloseTo(Math.sin(0.5), 12);
  });
  test('單位：數字和變數換成欄位的單位', () => {
    const leg = { si: 0.043, dim: 'len' } as Value;
    expect(calc('legLen * 2 + 10', mm, { legLen: leg })).toBeCloseTo(96, 9);
    expect(calc('1cm + 1in', mm)).toBeCloseTo(35.4, 9);
    expect(calc('legLen', UNITS.cm, { legLen: leg })).toBeCloseTo(4.3, 9);
    // 沒有單位的情境：比值用 SI，所以寬 / 間距是對的
    expect(calc('w / p', none, { w: { si: 0.1, dim: 'len' }, p: { si: 0.02, dim: 'len' } })).toBeCloseTo(5, 9);
    expect(calc('legLen * ratio', mm, { legLen: leg, ratio: { si: 0.5, dim: 'none' } })).toBeCloseTo(21.5, 9);
    expect(calc('90°', UNITS.rad)).toBeCloseTo(Math.PI / 2, 12);
    expect(() => calc('a', mm, { a: { si: 1, dim: 'ang' } })).toThrow(/「a」是角度，不能用在長度的地方/);
    expect(() => calc('5kg', mm)).toThrow(/重量/);
  });
  test('列出用到的變數', () => {
    expect([...refs(parse('a + max(b, 2*c) - a'))].sort()).toEqual(['a', 'b', 'c']);
    expect([...refs(parse('寬度 * 2'))]).toEqual(['寬度']);
  });
  test('語法錯誤給清楚的中文訊息', () => {
    fails('', /空的/);
    fails('1 +', /沒寫完/);
    fails('(1 + 2', /括號沒有關上/);
    fails('1 + 2)', /多了一個「\)」/);
    fails('2 3', /少了 \+ - \* \//);
    fails('1..2', /數字寫錯/);
    fails('3 * * 2', /看不懂/);
    fails('2x', /不是單位/);
    fails('sqrt(1, 2)', /剛好 1 個/);
    fails('max()', /1 到 32 個/);
    fails('min', /是函數/);
    fails('mm', /是單位/);
    fails('1 / 0', /除以 0/);
    fails('sqrt(-1)', /負數/);
    fails('foo', /沒有叫「foo」的變數/);
  });
  test('拒絕惡意輸入：不能呼叫程式、取屬性、跑字串', () => {
    const evil = [
      'eval("1")', 'Function("return 1")()', 'constructor', 'process.exit()', 'globalThis', 'a.b', 'a[0]', '`x`', "'x'", '"x"',
      'x => x', '1; 2', 'a = 1', '1 ** 2', '2 ^ 3', '!1', '1 && 2', '1 | 2', '__proto__', 'this', 'new Date()', 'import("x")', '{}', '\\u0061',
      'min.constructor', 'toString()', 'valueOf()', 'hasOwnProperty("a")', 'alert(1)', 'require("fs")',
    ];
    for (const s of evil) expect(() => calc(s), s).toThrow(ExprError);
    // 變數名稱是 constructor、__proto__ 時也只查自己的表，不會碰到物件原型
    const r = solveVars([{ name: 'a', value: 'constructor + 1', unit: '', note: '' }]);
    expect(r.errors[0].text).toMatch(/沒有叫「constructor」的變數/);
    expect(solveVars([{ name: '__proto__', value: 1, unit: '', note: '' }]).values.get('__proto__')).toEqual({ si: 1, dim: 'none' });
  });
  test('太長、太多層會拒絕；1e999 不是有限數', () => {
    fails('1+'.repeat(150) + '1', /太長/);
    fails('('.repeat(30) + '1' + ')'.repeat(30), /太多層/);
    fails('-'.repeat(30) + '1', /太多層/);
    fails('1e999', /太大/);
    fails('1e300 * 1e300', /不是有限的數/);
  });
});

describe('變數表', () => {
  const v = (name: string, value: number | string, unit = 'mm'): Var => ({ name, value, unit, note: '' });
  test('變數可以用其他變數，順序不拘', () => {
    const r = solveVars([v('b', 'a * 2'), v('a', 10), v('c', 'b + 1cm', 'cm')]);
    expect(r.errors).toEqual([]);
    expect(r.values.get('b')!.si).toBeCloseTo(0.02, 12);
    expect(r.values.get('c')!.si).toBeCloseTo(0.03, 12);
  });
  test('循環參照、不存在、名稱錯誤、單位錯誤都回報', () => {
    const r = solveVars([v('a', 'b + 1'), v('b', 'c'), v('c', 'a'), v('d', 'nope'), v('e', 'd + 1'), v('2x', 1), v('mm', 1), v('a', 3), v('f', 1, 'parsec'), v('gg', '1 +')]);
    const t = (k: string) => r.errors.filter((e) => e.key === k).map((e) => e.text).join('｜');
    expect(t('var:a')).toMatch(/互相參照.*a → b → c → a/);
    expect(t('var:a')).toMatch(/已經有叫「a」/);
    expect(t('var:b') + t('var:c')).toMatch(/互相參照|本身有錯/);
    expect(t('var:d')).toMatch(/沒有叫「nope」的變數/);
    expect(t('var:e')).toMatch(/「d」本身有錯/);
    expect(t('var:2x')).toMatch(/不能用數字開頭/);
    expect(t('var:mm')).toMatch(/函數或單位/);
    expect(t('var:f')).toMatch(/不認得的單位/);
    expect(t('var:gg')).toMatch(/沒寫完/);
  });
  test('改名時運算式一起改，不會改到其他名稱的一部分', () => {
    const d = { ...new Maker('x').doc, vars: [v('leg', 10), v('legLen', 'leg * 2')], exprs: { 'a.z': 'leg + legLen' } } as VD;
    const n = renameVar(d, 'leg', 'thigh') as VD;
    expect(n.vars!.map((x) => [x.name, x.value])).toEqual([['thigh', 10], ['legLen', 'thigh * 2']]);
    expect(n.exprs!['a.z']).toBe('thigh + legLen');
  });
  test('讀檔：壞資料丟掉', () => {
    const s = sanitizeVars({
      vars: [{ name: 'a', value: 1, unit: 'mm', note: 'ok' }, { name: 'a', value: 2, unit: 'mm' }, { name: 'b', value: NaN }, { name: 'c', value: 'x'.repeat(500) }, { name: 'eval(', value: 1 }, { name: 'd', value: 'a*2', unit: 'parsec', note: 5 }, null],
      exprs: { 'p1.z': 'a', 'p1.pos.x': '1', 'ghost.z': '1', 'p1.__proto__.x': '1', 'p1': '1', 'p1.y': 3 },
      mirrors: [{ a: 'p1', b: 'p2' }, { a: 'p1', b: 'p2' }, { a: 'p1', b: 'p1' }, { a: 'p1', b: 'ghost' }],
    }, new Set(['p1', 'p2']));
    expect(s.vars).toEqual([{ name: 'a', value: 1, unit: 'mm', note: 'ok' }, { name: 'd', value: 'a*2', unit: '', note: '' }]);
    expect(s.exprs).toEqual({ 'p1.z': 'a', 'p1.pos.x': '1' });
    expect(s.mirrors).toEqual([{ a: 'p1', b: 'p2', axis: 'y' }]);
    expect(sanitizeVars(null, new Set())).toEqual({ vars: [], exprs: {}, mirrors: [] });
  });
});

describe('套用到零件', () => {
  function bar() {
    const m = new Maker('x');
    m.add('base', 'plate', { design: { x: 0.2, y: 0.2, z: 0.004 }, world: pose(0, 0, 0.002) });
    m.add('postL', 'rod', { name: '左柱', on: ['base', 'top'], design: { r: 0.005, h: 0.05 }, world: pose(0, 0.05, 0.029) });
    m.add('postR', 'rod', { name: '右柱', on: ['base', 'top'], design: { r: 0.005, h: 0.05 }, world: pose(0, -0.05, 0.029) });
    m.add('arm', 'bearing', { on: ['base', 'left'], design: { limited: 1, lo: -0.2, hi: 1 } });
    m.add('arm2', 'bearing', { on: ['base', 'right'], design: { limited: 1, lo: -0.2, hi: 1 } });
    return m.doc as VD;
  }
  const P = (d: Doc) => placeAll(d, resolveAll(d), {});
  test('尺寸、安裝位置、角度、世界位置', () => {
    const d = { ...bar(), vars: [{ name: 'h', value: 80, unit: 'mm', note: '' }], exprs: { 'postL.h': 'h', 'postL.pos.x': '10', 'postL.rot.z': '90', 'postR.world.z': 'h / 2 + 4' } } as VD;
    const { doc, errors } = applyVars(d);
    expect(errors).toEqual([]);
    expect(partById(doc, 'postL')!.design!.h).toBeCloseTo(0.08, 12);
    expect(partById(doc, 'postL')!.pos[0]).toBeCloseTo(0.01, 12);
    expect(resolveAll(doc).get('postL')!.d.h).toBeCloseTo(0.08, 12);
    expect(P(doc).get('postR')!.body.pos[2]).toBeCloseTo(0.044, 12);
    const z = P(doc).get('postL')!.body.rot; expect(Math.abs(z[0])).toBeCloseTo(Math.SQRT1_2, 9); expect(Math.abs(z[3])).toBeCloseTo(Math.SQRT1_2, 9);
    // 重複套用不變
    expect(applyVars({ ...doc, ...getVars(doc) } as VD).doc.parts).toEqual(doc.parts);
  });
  test('欄位錯誤：零件不在、沒有這個尺寸、選項欄位、超出範圍', () => {
    const d = { ...bar(), vars: [], exprs: { 'ghost.h': '1', 'postL.nope': '1', 'arm.limited': '1', 'postL.r': '-5', 'postL.h': 'oops +' } } as VD;
    const e = Object.fromEntries(applyVars(d).errors.map((x) => [x.key, x.text]));
    expect(e['ghost.h']).toMatch(/找不到零件/);
    expect(e['postL.nope']).toMatch(/沒有「nope」這個尺寸/);
    expect(e['arm.limited']).toMatch(/是選項/);
    expect(e['postL.r']).toMatch(/超出「半徑」可用範圍/);
    expect(e['postL.h']).toMatch(/沒寫完/);
    expect(typeof fieldOf(d, 'postL')).toBe('string');
    expect(fieldsOf(d, 'postL').map((f) => f.field)).toEqual(['r', 'h', 'fill', 'pos.x', 'pos.y', 'pos.z', 'rot.x', 'rot.y', 'rot.z', 'world.x', 'world.y', 'world.z']);
  });
  test('對稱：位置 y 取反、轉動範圍反號、尺寸照抄', () => {
    const d = { ...bar(), pose: { arm: 0.4 }, vars: [{ name: 'h', value: 70, unit: 'mm', note: '' }], exprs: { 'postL.h': 'h', 'postL.world.x': '30' }, mirrors: [{ a: 'postL', b: 'postR', axis: 'y' }, { a: 'arm', b: 'arm2', axis: 'y' }] as Mirror[] } as VD;
    const { doc, errors } = applyVars(d), p = P(doc);
    expect(errors).toEqual([]);
    const a = p.get('postL')!.body, b = p.get('postR')!.body;
    expect(b.pos[0]).toBeCloseTo(a.pos[0], 12); expect(b.pos[1]).toBeCloseTo(-a.pos[1], 12); expect(b.pos[2]).toBeCloseTo(a.pos[2], 12);
    expect(partById(doc, 'postR')!.design!.h).toBeCloseTo(0.07, 12);
    const r = resolveAll(doc).get('arm2')!;
    expect([r.d.lo, r.d.hi]).toEqual([-1, 0.2]);
    expect(doc.pose.arm2).toBeCloseTo(-0.4, 12);
    expect(P(doc).get('arm2')!.body.pos[1]).toBeCloseTo(-P(doc).get('arm')!.body.pos[1], 12);
  });
  test('對稱的錯誤：b 有運算式、型號不同、循環、b 在 a 上面', () => {
    const d = { ...bar(), exprs: { 'postR.h': '10' }, mirrors: [{ a: 'postL', b: 'postR', axis: 'y' }, { a: 'base', b: 'arm', axis: 'y' }, { a: 'arm', b: 'arm2', axis: 'y' }, { a: 'arm2', b: 'arm', axis: 'y' }] as Mirror[] } as VD;
    const e = applyVars(d).errors.map((x) => `${x.key} ${x.text}`).join('\n');
    expect(e).toMatch(/postR.h .*跟著對稱的零件走/);
    expect(e).toMatch(/mirror:base>arm .*型號不同/);
    expect(e).toMatch(/mirror:arm2>arm .*循環|mirror:arm>arm2 .*循環/);
    const up = { ...bar(), mirrors: [{ a: 'postL', b: 'base', axis: 'y' }] as Mirror[] } as VD;
    up.parts = up.parts.map((p) => (p.id === 'postL' ? p : p.id === 'base' ? { ...p, type: 'rod' } : p));
    expect(applyVars(up).errors.map((x) => x.text).join()).toMatch(/裝在它下面/);
  });
  test('整棵樹配對', () => {
    const d = bar();
    expect(pairSubtrees(d, 'postL', 'postR')).toEqual([{ a: 'postL', b: 'postR', axis: 'y' }]);
    expect(pairSubtrees(d, 'base', 'postL')).toMatch(/裝在另一個上面/);
    expect(pairSubtrees(d, 'postL', 'arm')).toMatch(/型號不同/);
    expect(bind(bind(d, 'postL.h', ' 40 '), 'postL.h', '')).toMatchObject({ exprs: {} });
  });
});

const mj = await loadMujoco();
describe('人形範例：一個 legLen 改兩條腿', () => {
  const base = humanoidDoc();
  /** 左腿的大腿、小腿長由 legLen 決定；骨盆高度跟著，腳底留在地面；右腿整條對稱左腿 */
  function driven(legLen: number): VD {
    const pairs = pairSubtrees(base, 'hipRollL', 'hipRollR');
    if (typeof pairs === 'string') throw new Error(pairs);
    return {
      ...base,
      vars: [{ name: 'legLen', value: legLen, unit: 'mm', note: '髖到膝、膝到踝的支架長（軸心到底片內側）' }, { name: 'T', value: 2, unit: 'mm', note: '支架板厚' }],
      exprs: {
        'thighL.z': 'legLen + T + 10', 'thighL.pos.x': 'legLen + T',
        'shinL.z': 'legLen + T + 10', 'shinL.pos.x': 'legLen + T',
        // 原本 legLen = 43 mm 時骨盆在 342.15 mm；兩段腿各加長多少，骨盆就升高多少
        'pelvis.pos.z': '342.15 + 2 * (legLen - 43)',
      },
      mirrors: pairs,
    };
  }
  const check = (d: Doc) => {
    const R = resolveAll(d), Pp = placeAll(d, R), a = analyze(d, R), f = designChecks(d, R, Pp, a);
    return { R, P: Pp, ground: f.filter((x) => x.fix === 'ground' && x.level !== 'info' || /離地|地面以下/.test(x.text)), bad: f.filter((x) => x.level === 'bad'), clash: interference(mj, d), issues: a.issues };
  };
  test('legLen = 43 mm 和原本一樣，沒有錯誤', () => {
    const { doc, errors } = applyVars(driven(43));
    expect(errors).toEqual([]);
    const c = check(doc);
    expect(c.clash).toEqual([]); expect(c.ground).toEqual([]); expect(c.issues).toEqual([]); expect(c.bad).toEqual([]);
    const P0 = placeAll(base, resolveAll(base));
    for (const id of ['pelvis', 'kneeL', 'footL', 'chest']) P0.get(id)!.body.pos.forEach((v, i) => expect(c.P.get(id)!.body.pos[i]).toBeCloseTo(v, 9));
  });
  test.each([60, 30])('legLen = %i mm：兩條腿一起變長／變短，腳著地、不重疊', (len) => {
    const { doc, errors } = applyVars(driven(len));
    expect(errors).toEqual([]);
    const c = check(doc), at = (id: string) => c.P.get(id)!.body.pos;
    // 大腿：髖軸到膝軸的距離 = 2 段支架（legLen + 板厚）+ 伺服殼尾到軸心
    for (const s of ['L', 'R']) {
      expect(c.R.get(`thigh${s}`)!.d.z).toBeCloseTo((len + 12) / 1000, 12);
      expect(c.R.get(`shin${s}`)!.d.z).toBeCloseTo((len + 12) / 1000, 12);
      expect(at(`hip${s}`)[2] - at(`knee${s}`)[2]).toBeCloseTo((len - 43) / 1000 + 0.08013, 9);
      expect(at(`knee${s}`)[2] - at(`ankle${s}`)[2]).toBeCloseTo((len - 43) / 1000 + 0.08013, 9);
    }
    // 左右對稱
    for (const id of subtree(doc, 'hipRollL')) {
      const r = id.replace(/L$/, 'R'), a = at(id), b = at(r);
      expect(b[0]).toBeCloseTo(a[0], 9); expect(b[1]).toBeCloseTo(-a[1], 9); expect(b[2]).toBeCloseTo(a[2], 9);
    }
    // 腳底在地面上（0.5 mm 以內），身體跟著升降
    const low = boundsOf(doc, c.R, c.P, doc.parts.map((p) => p.id)).min[2];
    expect(Math.abs(low)).toBeLessThan(0.0005);
    expect(at('pelvis')[2]).toBeCloseTo(0.34215 + (2 * (len - 43)) / 1000, 9);
    expect(c.ground).toEqual([]);
    expect(c.clash).toEqual([]);
    expect(c.issues).toEqual([]);
    expect(c.bad).toEqual([]);
    // 匯流排伺服 ID 沒有被抄成一樣
    expect(resolveAll(doc).get('hipR')!.d.id).not.toBe(resolveAll(doc).get('hipL')!.d.id);
  });
  test('沒有對稱時只有左腿變長，右腳會離地（證明對稱有作用）', () => {
    const d = driven(60), { doc } = applyVars({ ...d, mirrors: [] });
    const R = resolveAll(doc), Pp = placeAll(doc, R);
    expect(boundsOf(doc, R, Pp, ['padL']).min[2]).toBeCloseTo(0, 6);
    expect(boundsOf(doc, R, Pp, ['padR']).min[2]).toBeCloseTo(0.034, 6);
    expect(R.get('thighR')!.d.z).toBeCloseTo(0.055, 12);
  });
});

describe('變數表元件', () => {
  test('畫得出表格、錯誤、綁定工具、左右同步工具', async () => {
    const { createElement } = await import('react'), { renderToString } = await import('react-dom/server'), { Vars } = await import('../src/ui/Vars.tsx');
    const d = { ...humanoidDoc(), vars: [{ name: 'legLen', value: 43, unit: 'mm', note: '腿長' }, { name: 'bad', value: 'legLen +', unit: 'mm', note: '' }], exprs: { 'thighL.z': 'legLen + 12' }, mirrors: [] } as VD;
    const { errors } = applyVars(d), change = () => {}, html = (e: Parameters<typeof renderToString>[0]) => renderToString(e).replaceAll('<!-- -->', '');
    const one = html(createElement(Vars, { doc: d, change, errors, sel: ['thighL'], select: () => {} }));
    expect(one).toContain('legLen'); expect(one).toContain('沒寫完'); expect(one).toContain('綁定「左大腿」的數值'); expect(one).toContain('legLen + 12');
    const two = html(createElement(Vars, { doc: d, change, errors, sel: ['hipRollL', 'hipRollR'] }));
    expect(two).toContain('和裝在上面的 11 個零件');
    expect(html(createElement(Vars, { doc: humanoidDoc(), change, errors: [] }))).toContain('還沒有變數');
  });
});
