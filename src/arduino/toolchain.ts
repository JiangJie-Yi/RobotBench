/** 編譯參數與檔案樹；Worker 與測試共用 */
import { boardFlags, type Board } from './boards.ts';
import { preprocess } from './sketch.ts';

export { CACHE_DONE, CACHE_NAME, CLANG_BYTES, CLANG_VERSION } from './constants.ts';

const core = import.meta.glob('./core/*', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
export const CORE_FILES: Record<string, string> = Object.fromEntries(Object.entries(core).map(([k, v]) => [k.replace('./core/', ''), v]));

/** 給 commands['clang++'] 的參數（不含程式名稱） */
export function clangArgs(board: Board) {
  return ['--target=wasm32-wasip1', '-mexec-model=reactor', '-O2', '-std=gnu++17', '-fno-exceptions', '-fno-rtti', '-fno-color-diagnostics', '-fno-caret-diagnostics', '-Wall', '-Wno-unused-function', '-Iarduino', ...boardFlags(board), 'sketch.cpp', 'arduino/core.cpp', '-o', 'sketch.wasm'];
}
export function sourceTree(sketch: string) {
  return { 'sketch.cpp': preprocess(sketch), arduino: { ...CORE_FILES } };
}
