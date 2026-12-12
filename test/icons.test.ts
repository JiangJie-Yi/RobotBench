import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { TYPES } from '../src/core/doc.ts';
import { FEATURED } from '../src/core/parts/featured.ts';
import { AXIS_LABEL, DRAG_HINTS, THEME_ICON, DEVICE_ICON, GRADE_ICON, GROUP_ICON, Icon, ICON_NAMES, iconFor, ICONS, MODE_ICON, PartIcon, TONE_ICON, toneOf, TOOL_ICON, TYPE_ICON, type IconName } from '../src/ui/icons.tsx';

const han = /[㐀-鿿]/;
const svg = (name: IconName) => renderToStaticMarkup(createElement(Icon, { name }));

describe('每個零件與分類都對得到圖示', () => {
  test.each(Object.keys(TYPES))('%s', (id) => {
    const t = TYPES[id], icon = iconFor(id);
    expect([id, icon]).not.toEqual([id, 'generic']);
    expect(ICONS[icon]).toBeDefined();
    // 有裝置種類的零件，圖示要跟裝置一致（型號表另外指定的除外）
    if (t.device && !(id in TYPE_ICON)) expect([id, icon]).toEqual([id, DEVICE_ICON[t.device]]);
  });
  test('零件庫的每個分類（含「我的」）都有分類圖示', () => {
    const groups = new Set(Object.values(TYPES).map((t) => t.group));
    for (const g of [...groups, '我的']) expect([g, iconFor(g)]).toEqual([g, GROUP_ICON[g as keyof typeof GROUP_ICON]]);
    for (const icon of Object.values(GROUP_ICON)) expect(ICONS[icon].section).toBe('分類');
  });
  test('型號表只指向存在的零件與圖示', () => {
    // 加工板還沒併進 TYPES 時，先確認它在 FEATURED 裡
    for (const [id, icon] of Object.entries(TYPE_ICON)) expect([id, id in TYPES || id in FEATURED, icon in ICONS]).toEqual([id, true, true]);
  });
  test('加工板有自己的圖示（併進 TYPES 前後都一樣）', () => {
    for (const id of Object.keys(FEATURED)) expect([id, iconFor(id)]).not.toEqual([id, 'generic']);
    expect(iconFor('machined')).toBe('machined');
  });
  test('查不到時回傳通用圖示', () => {
    for (const k of ['', 'noSuchPart', 'toString', '__proto__', null, undefined]) expect(iconFor(k)).toBe('generic');
  });
});

describe('工具、模式、判讀、來源等級都有圖示', () => {
  test('對照表沒有指向不存在的圖示', () => {
    for (const icon of [...Object.values(TOOL_ICON), ...Object.values(MODE_ICON), ...Object.values(TONE_ICON), ...Object.values(GRADE_ICON), ...Object.values(DEVICE_ICON)]) expect(ICONS[icon]).toBeDefined();
  });
  test('任務要求的工具都在', () => {
    for (const k of ['move', 'rotate', 'joint', 'mate', 'box', 'align', 'undo', 'redo', 'copy', 'mirror', 'remove', 'hide', 'isolate']) expect(k in TOOL_ICON).toBe(true);
  });
  test('拖曳：軸名、提示、吸附開關都有圖示', () => {
    for (const a of Object.values(AXIS_LABEL)) expect(ICONS[a.icon].label).toContain(a.name);
    for (const h of DRAG_HINTS) expect([h.key, ICONS[h.icon]?.section !== undefined, han.test(h.text)]).toEqual([h.key, true, true]);
    for (const k of ['drag', 'magnet', 'magnetOff', 'numeric']) expect(k in TOOL_ICON).toBe(true);
  });
  test('主題切換有淺色、深色、跟著系統', () => {
    expect(Object.keys(THEME_ICON).sort()).toEqual(['auto', 'dark', 'light']);
    for (const n of Object.values(THEME_ICON)) expect(ICONS[n]).toBeDefined();
  });
  test('各處的判讀字眼都對到四種狀態', () => {
    expect(['good', 'ok', true].map(toneOf)).toEqual(['good', 'good', 'good']);
    expect(['warn', 'watch'].map(toneOf)).toEqual(['warn', 'warn']);
    expect(['bad', 'danger', false].map(toneOf)).toEqual(['bad', 'bad', 'bad']);
    expect(['info', undefined, 'x'].map(toneOf)).toEqual(['info', 'info', 'info']);
  });
  test('三種模式、四種判讀、四個來源等級', () => {
    expect(Object.keys(MODE_ICON).sort()).toEqual(['design', 'test', 'wire']);
    expect(Object.keys(TONE_ICON).sort()).toEqual(['bad', 'good', 'info', 'warn']);
    expect(Object.keys(GRADE_ICON).sort()).toEqual(['A', 'B', 'C', 'D']);
  });
});

describe('每個圖示都有中文標籤、風格一致', () => {
  test('標籤是中文且不重複', () => {
    const labels = ICON_NAMES.map((n) => ICONS[n].label);
    for (const [i, l] of labels.entries()) expect([ICON_NAMES[i], han.test(l)]).toEqual([ICON_NAMES[i], true]);
    expect(new Set(labels).size).toBe(labels.length);
  });
  test.each(ICON_NAMES)('%s：24 格、currentColor、有 title 與 aria-label、沒有寫死顏色', (name) => {
    const s = svg(name);
    expect(s).toContain('viewBox="0 0 24 24"');
    expect(s).toContain('stroke="currentColor"');
    expect(s).toContain('stroke-width="1.75"');
    expect(s).toContain(`<title>${ICONS[name].label}</title>`);
    expect(s).toContain(`aria-label="${ICONS[name].label}"`);
    expect(s).toContain('role="img"');
    expect(s).not.toMatch(/#[0-9a-f]{3,6}\b|rgb\(|stroke-width="(?!1\.75")/i);
    // 座標都畫在 24 格裡
    for (const m of s.matchAll(/\b(?:cx|cy|x|y)="(-?[\d.]+)"/g)) expect([name, +m[1] >= 0 && +m[1] <= 24]).toEqual([name, true]);
    for (const m of s.matchAll(/ d="([^"]+)"/g)) for (const n of m[1].match(/-?\d*\.?\d+/g) ?? []) expect([name, Math.abs(+n) <= 24]).toEqual([name, true]);
  });
  test('裝飾用（旁邊已有文字）時螢幕閱讀器略過，但仍有提示', () => {
    const s = renderToStaticMarkup(createElement(Icon, { name: 'move', decorative: true }));
    expect(s).toContain('aria-hidden="true"');
    expect(s).toContain('<title>移動</title>');
    expect(s).not.toContain('role="img"');
  });
  test('零件圖示的標籤是零件名稱', () => {
    expect(renderToStaticMarkup(createElement(PartIcon, { type: 'sts3215' }))).toContain(`aria-label="${TYPES.sts3215.name}"`);
  });
});
