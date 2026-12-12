/**
 * C++ 的動作（切換語言時的起始程式、執行前編譯、錯誤標記）。useCpp 在需要時才動態載入這個檔案，首頁不帶。
 */
import type { EditorView } from 'codemirror';
import type { Lang, CppState } from '../ui/LangSwitch.tsx';
import carPy from '../programs/car.py?raw';
import armPy from '../programs/arm.py?raw';
import { CompileError, compileSketch, compilerCached, downloadSize } from './compile.ts';
import { clearErrors, markErrors, plainMessage } from './editor.ts';

export { cancelCompile, compilerCached } from './compile.ts';
export { clearErrors };

const BLANK_CPP = `// Arduino C++（ESP32）。這是模擬 API：函式由模擬器提供，不是跑真的晶片指令。
// 時間只在呼叫 delay()、digitalWrite() 這類硬體函式時前進，所以 loop() 裡記得有 delay()。

void setup() {
  Serial.begin(115200);
  Serial.println("開始");
}

void loop() {
  delay(10);
}
`;
const BLANK_PY = `from machine import Pin
import time

while True:
    time.sleep_ms(10)
`;
/** 第一次切到另一種語言時給的程式：內建範例有對應的 Arduino 版，就用它 */
export async function starter(to: Lang, from: string) {
  if (to === 'py') return BLANK_PY;
  if (from.trim() === carPy.trim()) return (await import('../programs/car.ino?raw')).default;
  if (from.trim() === armPy.trim()) return (await import('../programs/arm.ino?raw')).default;
  return BLANK_CPP;
}

/** 執行前編譯；回傳 WASM，失敗或取消回傳 null（原因已印在輸出區） */
export async function prepare(source: string, view: EditorView | null, print: (text: string, bad?: boolean) => void, setState: (s: CppState) => void): Promise<{ wasm: Uint8Array | null; marked: boolean }> {
  const cached = await compilerCached();
  setState(cached ? { kind: 'compiling' } : { kind: 'download', done: 0, total: 0 });
  if (!cached) print(`第一次使用 C++：下載編譯器（約 ${downloadSize()}），之後存在這台電腦的瀏覽器，不用再下載。`);
  try {
    const r = await compileSketch(source, 'esp32', (done, total) => { if (!cached) setState(done >= total ? { kind: 'compiling' } : { kind: 'download', done, total }); });
    const errs = r.diagnostics.filter((d) => d.severity === 'error'), warns = r.diagnostics.filter((d) => d.severity === 'warning' && d.file === 'sketch.ino');
    for (const d of [...errs, ...warns].slice(0, 12)) print(`${d.severity === 'error' ? '錯誤' : '注意'}${d.line ? `（第 ${d.line} 行）` : ''}：${plainMessage(d.message)}${d.file && d.file !== 'sketch.ino' ? `〔${d.file}〕` : ''}`, d.severity === 'error');
    if (!r.ok && !errs.length) print(`編譯失敗：${r.log.trim().split('\n').slice(-3).join(' ') || '原因不明'}`, true);
    if (view) view.dispatch(markErrors(view.state, r.diagnostics));
    setState(r.ok ? { kind: 'ok', ms: r.ms, bytes: r.wasm!.length } : { kind: 'errors', n: Math.max(1, errs.length) });
    return { wasm: r.ok ? r.wasm!.slice() : null, marked: r.diagnostics.length > 0 };
  } catch (e) {
    const c = e instanceof CompileError && e.cancelled;
    print(c ? '已取消下載。下次執行 C++ 時會接著下載。' : e instanceof Error ? e.message : String(e), !c);
    setState({ kind: 'idle', cached: false });
    return { wasm: null, marked: false };
  }
}
