import { describe, expect, test } from 'vitest';
import { resolveAll, type Doc } from '../src/core/doc.ts';
import { addGroup, addToGroup, between, customGroups, toggleHidden, withAncestors, dropFromGroup, freeName, groupMass, matches, removeGroup, renameGroup, subsystems } from '../src/core/groups.ts';
import { Maker, pose } from '../src/core/maker.ts';
import { EXAMPLES } from '../src/examples/index.ts';

const make = (id: string) => EXAMPLES.find((e) => e.id === id)!.make();
/** 每個子系統裡的零件名稱 */
function named(doc: Doc) {
  const R = resolveAll(doc), out: Record<string, string[]> = {};
  for (const g of subsystems(doc, R)) out[g.name] = g.ids.map((x) => doc.parts.find((p) => p.id === x)!.name);
  return out;
}

describe.each(EXAMPLES.map((e) => [e.name, e] as const))('範例 %s', (_n, e) => {
  test('每個零件剛好分到一個子系統，沒有空的子系統', () => {
    const doc = e.make(), g = subsystems(doc, resolveAll(doc)), all = g.flatMap((x) => x.ids);
    expect(all.length).toBe(doc.parts.length);
    expect(new Set(all)).toEqual(new Set(doc.parts.map((p) => p.id)));
    expect(g.every((x) => x.ids.length > 0)).toBe(true);
    expect(new Set(g.map((x) => x.key)).size).toBe(g.length);
  });
  test('子系統總重加起來等於整台', () => {
    const doc = e.make(), R = resolveAll(doc), g = subsystems(doc, R);
    expect(g.reduce((s, x) => s + groupMass(R, x.ids), 0)).toBeCloseTo(groupMass(R, doc.parts.map((p) => p.id)), 9);
  });
});

describe('分得合理', () => {
  test('人形：左右手腳、軀幹、電源、控制各自一組', () => {
    const n = named(make('humanoid'));
    expect(Object.keys(n)).toEqual(['軀幹', '左臂', '右臂', '左腿', '右腿', '電源', '控制與感測']);
    for (const side of ['左', '右']) {
      expect(n[`${side}腿`]).toHaveLength(12);
      expect(n[`${side}腿`]).toEqual(expect.arrayContaining([`${side}膝`, `${side}髖側擺`, `${side}腳板`, `${side}腳底膠墊`, `${side}大腿`]));
      expect(n[`${side}臂`]).toEqual([`${side}肩前後`, `${side}肩側舉`, `${side}上臂`, `${side}肘`, `${side}前臂`, `${side}手`]);
      expect(n[`${side}腿`].every((x) => x.startsWith(side))).toBe(true);
    }
    expect(n['軀幹']).toEqual(expect.arrayContaining(['骨盆板', '肩板', '頭', '脖子', '電路板層']));
    expect(n['軀幹']).toHaveLength(13);
    expect(n['電源'].sort()).toEqual(['5 V 降壓板', '電池']);
    expect(n['控制與感測'].sort()).toEqual(['ESP32 控制板', '伺服轉接板', '慣性感測器'].sort());
  });
  test('人形：點「左腿」就看得到「左膝」', () => {
    const doc = make('humanoid'), R = resolveAll(doc), legL = subsystems(doc, R).find((g) => g.name === '左腿')!;
    expect(legL.ids).toContain('kneeL');
    expect([...matches(doc, R, '左膝')]).toEqual(['kneeL']);
  });
  test('平衡車：底盤、驅動、電源、控制', () => {
    const n = named(make('car'));
    expect(Object.keys(n)).toEqual(['底盤', '驅動', '電源', '控制與感測']);
    expect(n['驅動'].sort()).toEqual(['右輪', '右馬達', '左輪', '左馬達'].sort());
    expect(n['控制與感測']).toEqual(expect.arrayContaining(['左驅動板', '右驅動板', '慣性感測器', 'ESP32 控制板', '電平轉換板']));
    expect(n['底盤']).toEqual(expect.arrayContaining(['底板', '中層板', '頂板', '左馬達支架']));
  });
  test('引擎車：引擎腳不是腿；懸吊、驅動分開', () => {
    const n = named(make('vehicle'));
    expect(Object.keys(n)).toEqual(['底盤', '懸吊與轉向', '驅動', '電源', '控制與感測']);
    expect(n['底盤']).toEqual(expect.arrayContaining(['左縱樑', '左引擎腳', '右引擎腳', '前車身', '電控托盤']));
    expect(n['驅動']).toEqual(expect.arrayContaining(['引擎', '變速箱', '差速器', '油箱', '左前輪', '右後輪轂']));
    expect(n['懸吊與轉向']).toEqual(expect.arrayContaining(['左前避震器', '右後輪架', '左前轉向機', '右前轉向節']));
    expect(n['懸吊與轉向']).toHaveLength(12);
    expect(n['電源']).toEqual(['汽車電瓶', '5 V 降壓板']);
  });
  test('手臂：底座、手臂、夾爪，木塊不算機器人', () => {
    const n = named(make('arm'));
    expect(Object.keys(n)).toEqual(['底座', '手臂', '夾爪', '電源', '控制與感測', '場地與物件']);
    expect(n['手臂']).toEqual(['肩', '上臂', '肘', '前臂', '腕', '手掌支架']);
    expect(n['夾爪']).toEqual(expect.arrayContaining(['夾爪', '固定指', '活動指', '活動指膠墊', '固定指膠墊', '活動爪座']));
    expect(n['場地與物件']).toEqual(['木塊']);
  });
  test('沒有名稱線索的零件跟著父零件；改名後重新分組', () => {
    const doc = make('humanoid'), renamed = { ...doc, parts: doc.parts.map((p) => (p.id === 'shinL' ? { ...p, name: '支架 A' } : p.id === 'footL' ? { ...p, name: '板子' } : p)) };
    const n = named(renamed);
    expect(n['左腿']).toEqual(expect.arrayContaining(['支架 A', '板子']));
  });
  test('空文件與只有一塊板子', () => {
    const empty = new Maker('空').doc;
    expect(subsystems(empty, resolveAll(empty))).toEqual([]);
    const m = new Maker('一塊');
    m.add('p', 'plate', { name: '板', world: pose(0, 0, 0.01) });
    expect(named(m.doc)).toEqual({ 底盤: ['板'] });
  });
});

describe('搜尋', () => {
  const doc = make('humanoid'), R = resolveAll(doc);
  test('名稱、零件種類、型號都找得到；多個字要全部符合', () => {
    expect(matches(doc, R, '膝').size).toBe(2);
    expect(matches(doc, R, 'STS3215').size).toBe(16);
    expect(matches(doc, R, '右 踝').size).toBe(3);
    expect(matches(doc, R, '電池').has('battery')).toBe(true);
    expect(matches(doc, R, '沒有這個').size).toBe(0);
  });
});

describe('自訂群組', () => {
  test('新增、改名、加零件、拿掉、刪除', () => {
    let doc: Doc & { groups?: { name: string; ids: string[] }[] } = make('humanoid');
    expect(customGroups(doc)).toEqual([]);
    doc = addGroup(doc, '雙膝', ['kneeL', 'kneeR', 'kneeL', 'nope']);
    expect(doc.groups).toEqual([{ name: '雙膝', ids: ['kneeL', 'kneeR'] }]);
    expect(freeName(doc, '雙膝')).toBe('雙膝 2');
    doc = addGroup(doc, '  ', []);
    expect(doc.groups![1].name).toBe('我的群組');
    doc = renameGroup(doc, 0, '膝蓋');
    doc = renameGroup(doc, 0, '   ');
    expect(doc.groups![0].name).toBe('膝蓋');
    doc = addToGroup(doc, 0, ['hipL', 'kneeL']);
    expect(doc.groups![0].ids).toEqual(['kneeL', 'kneeR', 'hipL']);
    doc = dropFromGroup(doc, 0, ['kneeR']);
    expect(doc.groups![0].ids).toEqual(['kneeL', 'hipL']);
    doc = removeGroup(doc, 1);
    expect(doc.groups!.map((g) => g.name)).toEqual(['膝蓋']);
    // 零件刪掉之後，群組裡的編號不會留著
    const gone = { ...doc, parts: doc.parts.filter((p) => p.id !== 'hipL') };
    expect(customGroups(gone)[0].ids).toEqual(['kneeL']);
  });
});

describe('結構樹畫面（伺服器端算繪，確認畫得出來）', () => {
  const doc = make('humanoid'), R = resolveAll(doc);
  const props = { doc, R, selected: ['kneeL'], select: () => {}, hidden: new Set(['footR']), setHidden: () => {}, isolate: () => {}, change: () => {} };
  const draw = async (view: string) => {
    const old = globalThis.localStorage;
    globalThis.localStorage = { getItem: () => view, setItem: () => {} } as unknown as Storage;
    try {
      const [{ createElement }, { renderToStaticMarkup }, { Tree }] = await Promise.all([import('react'), import('react-dom/server'), import('../src/ui/Tree.tsx')]);
      return renderToStaticMarkup(createElement(Tree, props));
    } finally { globalThis.localStorage = old; }
  };
  test('依子系統：群組收著，標題有件數與總重', async () => {
    const html = await draw('sub');
    for (const g of ['軀幹', '左臂', '右臂', '左腿', '右腿', '電源', '控制與感測', '我的群組', '自動分組']) expect(html).toContain(g);
    expect(html).not.toContain('左膝'); // 收著，點「左腿」才出現
    expect(html).toContain('隱藏了 1 個零件');
    expect(html).toMatch(/左腿<\/span><span class="rt-count">12<\/span>/);
  });
  test('依零件樹：零件一層一層排，有重量', async () => {
    const html = await draw('tree');
    expect(html).toContain('左膝');
    expect(html).toMatch(/data-row="kneeL" data-on="true"/);
    expect(html).toMatch(/data-row="footR"[^>]*data-hidden="true"/);
    expect((html.match(/class="rt-mass"/g) ?? []).length).toBe(54);
  });
});

describe('列表操作', () => {
  test('Shift 連選、批次隱藏、搜尋時保留上層', () => {
    expect(between(['a', 'b', 'c', 'd'], 'd', 'b')).toEqual(['b', 'c', 'd']);
    expect(between(['a', 'b'], null, 'b')).toEqual(['b']);
    expect(between(['a', 'b'], 'x', 'a')).toEqual(['a']);
    expect([...toggleHidden(new Set(['a']), ['a', 'b'])].sort()).toEqual(['a', 'b']);
    expect([...toggleHidden(new Set(['a', 'b', 'z']), ['a', 'b'])]).toEqual(['z']);
    const doc = make('humanoid');
    expect([...withAncestors(doc, ['kneeL'])]).toEqual(['kneeL', 'thighL', 'hipL', 'hipForkL', 'hipRollL', 'pelvis']);
  });
});
