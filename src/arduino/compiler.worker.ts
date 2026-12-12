/**
 * C++ 編譯器 Worker。只有使用者切到 C++ 並按執行時才建立；@yowasp/clang 在這裡才動態載入，首頁不受影響。
 * 下載的檔案（約 104 MB）存進 Cache Storage，之後不再重新下載。
 */
import { BOARDS, type Board } from './boards.ts';
import { parseDiagnostics, type Diagnostic } from './sketch.ts';
import { CACHE_DONE, CACHE_NAME, clangArgs, sourceTree } from './toolchain.ts';

export type ToCompiler = { type: 'compile'; id: number; source: string; board: Board['id'] };
export type FromCompiler =
  | { type: 'progress'; done: number; total: number }
  | { type: 'result'; id: number; ok: boolean; wasm: Uint8Array | null; diagnostics: Diagnostic[]; log: string; ms: number }
  | { type: 'error'; id: number; message: string; offline: boolean };

// 不用 lib webworker（會改掉整個專案的全域型別），自己寫 Worker 用到的部分
const scope = self as unknown as { postMessage(m: unknown, t: Transferable[]): void; onmessage: ((e: MessageEvent<ToCompiler>) => void) | null; fetch: typeof fetch };
const send = (m: FromCompiler, t?: Transferable[]) => scope.postMessage(m, t ?? []);

// 編譯器的檔案改從 Cache Storage 拿；沒有才下載，下載完存起來
const realFetch = scope.fetch.bind(self);
const isToolchain = (url: string) => /llvm[^/]*\.(wasm|tar)(\?|$)/.test(url);
scope.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!isToolchain(url) || typeof caches === 'undefined') return realFetch(input, init);
  const cache = await caches.open(CACHE_NAME);
  const hit = await cache.match(url);
  if (hit) return hit;
  const res = await realFetch(input, init);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  pending.push(cache.put(url, res.clone()));
  return res;
};
const pending: Promise<void>[] = [];

type Clang = (args: string[], files: object, opts: object) => Promise<Record<string, unknown>>;
type Progress = { doneLength: number; totalLength: number };
let clang: Promise<Clang> | null = null;
const progress = ({ doneLength, totalLength }: Progress) => send({ type: 'progress', done: doneLength, total: totalLength });
// clang++ 第一步（-###）下載檔案時不會轉交 fetchProgress，所以先用 runLLVM(null) 只下載、不執行，這樣進度條才會動
const load = () => (clang ??= import('@yowasp/clang').then(async (m) => {
  await (m.runLLVM as unknown as (a: null, f: object, o: object) => Promise<unknown>)(null, {}, { fetchProgress: progress });
  return m.commands['clang++'] as unknown as Clang;
}));

async function compile(m: ToCompiler) {
  const t0 = performance.now();
  let log = '';
  const dec = new TextDecoder();
  const run = await load();
  const opts = { stdout: (b: Uint8Array | null) => { if (b) log += dec.decode(b, { stream: true }); }, stderr: (b: Uint8Array | null) => { if (b) log += dec.decode(b, { stream: true }); } };
  let files: Record<string, unknown> | null = null;
  try { files = await run(clangArgs(BOARDS[m.board]), sourceTree(m.source), opts); } catch (e) {
    // 編譯失敗時丟出 Exit，錯誤訊息已經在 log 裡
    if (!(e instanceof Error) || !/Exited with status|code/.test(e.message + String((e as { code?: number }).code))) throw e;
  }
  // 第一次下載完：等快取寫好，再寫一個完成記號
  if (pending.length) {
    await Promise.all(pending.splice(0)); await (await caches.open(CACHE_NAME)).put(CACHE_DONE, new Response('ok'));
    // 新版下載好了，刪掉舊版編譯器的快取（每版約 104 MB）
    for (const name of await caches.keys()) if (name.startsWith('robotbench-clang-') && name !== CACHE_NAME) await caches.delete(name);
  }
  const wasm = files && files['sketch.wasm'] instanceof Uint8Array ? (files['sketch.wasm'] as Uint8Array) : null;
  send({ type: 'result', id: m.id, ok: !!wasm, wasm, diagnostics: parseDiagnostics(log), log, ms: Math.round(performance.now() - t0) }, wasm ? [wasm.buffer] : []);
}

scope.onmessage = (e: MessageEvent<ToCompiler>) => {
  const m = e.data;
  compile(m).catch((err) => {
    clang = null;
    const message = err instanceof Error ? err.message : String(err);
    send({ type: 'error', id: m.id, message, offline: err instanceof TypeError || /fetch|network|HTTP|Failed/i.test(message) || !navigator.onLine });
  });
};
