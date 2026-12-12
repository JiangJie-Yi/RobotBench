/** 審查 R-002：程式編輯器重建時用的是「第一次載入的文件」的程式，不是現在這台的程式 */
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

describe('R-002 程式編輯器內容和目前文件不同步', () => {
  const src = readFileSync(new URL('../../src/ui/Workbench.tsx', import.meta.url), 'utf8');
  test('EditorView 不可以用 first.doc.program 建立（熱更新或重新掛載時會換回第一台的程式）', () => {
    expect(src).not.toMatch(/new EditorView\(\{\s*doc:\s*first\.doc\.program/);
  });
});
