/**
 * 主執行緒呼叫 C++ 編譯器的地方。Worker 只在第一次編譯時建立，閒置 3 分鐘後關掉以釋放記憶體
 * （之後再編譯會從 Cache Storage 載入，不用重新下載）。
 */
import type { FromCompiler, ToCompiler } from './compiler.worker.ts';
import type { Board } from './boards.ts';
import type { Diagnostic } from './sketch.ts';
import { CACHE_DONE, CACHE_NAME, CLANG_BYTES } from './constants.ts';

export interface Compiled { ok: boolean; wasm: Uint8Array | null; diagnostics: Diagnostic[]; log: string; ms: number }
export class CompileError extends Error { constructor(message: string, readonly offline: boolean, readonly cancelled = false) { super(message); } }

let worker: Worker | null = null, idle: ReturnType<typeof setTimeout> | null = null, nextId = 1;
const memo = new Map<string, Compiled>();

/** 編譯器是不是已經下載過（存在這台電腦的瀏覽器裡） */
export async function compilerCached() {
  try { return typeof caches !== 'undefined' && (await caches.has(CACHE_NAME)) && !!(await (await caches.open(CACHE_NAME)).match(CACHE_DONE)); } catch { return false; }
}
export const downloadSize = () => `${Math.round(CLANG_BYTES / 1e6)} MB`;

/** 取消：關掉 Worker（下載到一半的不會存進快取） */
export function cancelCompile() {
  if (idle) clearTimeout(idle);
  worker?.terminate(); worker = null;
  for (const r of waiting.values()) r(new CompileError('已取消', false, true));
  waiting.clear();
}
const waiting = new Map<number, (e: CompileError) => void>();

export function compileSketch(source: string, board: Board['id'], onProgress?: (done: number, total: number) => void): Promise<Compiled> {
  const key = `${board}\n${source}`, hit = memo.get(key);
  if (hit) return Promise.resolve(hit);
  if (idle) clearTimeout(idle);
  worker ??= new Worker(new URL('./compiler.worker.ts', import.meta.url), { type: 'module' });
  const w = worker, id = nextId++;
  return new Promise<Compiled>((resolve, reject) => {
    waiting.set(id, reject);
    const done = () => { waiting.delete(id); w.removeEventListener('message', on); idle = setTimeout(() => { if (worker === w && !waiting.size) { w.terminate(); worker = null; } }, 180_000); };
    const on = (e: MessageEvent<FromCompiler>) => {
      const m = e.data;
      if (m.type === 'progress') onProgress?.(m.done, m.total);
      else if (m.id !== id) return;
      else if (m.type === 'result') { done(); const r = { ok: m.ok, wasm: m.wasm, diagnostics: m.diagnostics, log: m.log, ms: m.ms }; if (memo.size > 8) memo.clear(); memo.set(key, r); resolve(r); }
      else if (m.type === 'error') { done(); if (worker === w) { w.terminate(); worker = null; } reject(new CompileError(m.offline ? `沒辦法下載 C++ 編譯器（約 ${downloadSize()}）：可能是離線或網路中斷。MicroPython 不受影響，連上網路後再按一次「執行」。` : `C++ 編譯器出錯：${m.message}`, m.offline)); }
    };
    w.addEventListener('message', on);
    w.onerror = (e) => { e.preventDefault(); waiting.delete(id); w.removeEventListener('message', on); if (worker === w) { w.terminate(); worker = null; } reject(new CompileError(`C++ 編譯器載入失敗：${e.message || '原因不明'}。MicroPython 不受影響。`, !navigator.onLine)); };
    w.postMessage({ type: 'compile', id, source, board } satisfies ToCompiler);
  });
}
