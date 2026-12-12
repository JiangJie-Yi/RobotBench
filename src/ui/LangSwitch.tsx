/**
 * 程式編輯器上方的細標題列：左邊語言切換（MicroPython／Arduino C++），右邊 C++ 的編譯狀態。
 * 圖示照 icons.tsx 的規則：24 × 24 格線、畫在 2–22 之間、stroke 1.75、圓頭圓角、currentColor。
 */
import type { ReactNode } from 'react';
import { Icon } from './icons.tsx';
import { CLANG_BYTES } from '../arduino/constants.ts';
import './langswitch.css';

export type Lang = 'py' | 'cpp';
export type CppState =
  | { kind: 'idle'; cached: boolean | null }
  | { kind: 'download'; done: number; total: number }
  | { kind: 'compiling' }
  | { kind: 'ok'; ms: number; bytes: number }
  | { kind: 'errors'; n: number };

const LANG_ICONS: Record<Lang | 'chip', { label: string; body: ReactNode }> = {
  // 一條 S 形的線加一個點：腳本語言
  py: { label: 'MicroPython', body: <><path d="M16.5 5.5H10a3.25 3.25 0 0 0 0 6.5h4a3.25 3.25 0 0 1 0 6.5H7.5" /><circle cx="17.25" cy="5.5" r="1" fill="currentColor" stroke="none" /></> },
  // C 加兩個加號
  cpp: { label: 'Arduino C++', body: <><path d="M11.5 7.6A5 5 0 1 0 11.5 16.4" /><path d="M14 12h4M16 10v4M18.5 12h3.5M20.25 10.25v3.5" /></> },
  chip: { label: '模擬的晶片', body: <><rect x="6" y="6" width="12" height="12" rx="1.5" /><path d="M9 6V3M12 6V3M15 6V3M9 21v-3M12 21v-3M15 21v-3M6 9H3M6 12H3M6 15H3M21 9h-3M21 12h-3M21 15h-3" /></> },
};
export function LangIcon({ name, size = 16 }: { name: keyof typeof LANG_ICONS; size?: number }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className="ico" data-icon={`lang-${name}`} aria-hidden focusable="false">
      {LANG_ICONS[name].body}
    </svg>
  );
}

const NAMES: Record<Lang, string> = { py: 'MicroPython', cpp: 'C++' };
export const CPP_NOTE = 'Arduino C++ 是「模擬 API」：digitalWrite、Wire、Servo 等函式由模擬器提供，不是跑真的晶片指令。setup 和 loop 的執行時間不代表實機速度（純運算在模擬裡不花時間）；attachInterrupt 的函式要等到下一次硬體呼叫才執行；模擬器還沒有類比電壓，analogRead 只回傳 0 或 4095。';

export function LangSwitch({ lang, set, disabled }: { lang: Lang; set: (l: Lang) => void; disabled?: boolean }) {
  return (
    <div className="lang-switch" role="radiogroup" aria-label="程式語言">
      {(['py', 'cpp'] as const).map((l) => (
        <button key={l} role="radio" aria-checked={lang === l} disabled={disabled} onClick={() => lang !== l && set(l)} title={l === 'py' ? 'MicroPython（ESP32）' : 'Arduino C++（ESP32，模擬 API）'}>
          <LangIcon name={l} />{NAMES[l]}
        </button>
      ))}
    </div>
  );
}

const mb = (b: number) => `${(b / 1e6).toFixed(0)} MB`;

/** 標題列：語言切換＋狀態。C++ 第一次下載時顯示進度與取消 */
export function CodeBar({ lang, set, state, cancel, busy }: { lang: Lang; set: (l: Lang) => void; state: CppState; cancel: () => void; busy: boolean }) {
  const size = mb(CLANG_BYTES);
  let status: ReactNode = null;
  if (lang === 'cpp') {
    if (state.kind === 'download') {
      const p = state.total ? state.done / state.total : 0;
      status = <>
        <span className="code-progress" role="progressbar" aria-label="下載 C++ 編譯器" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(p * 100)}><span style={{ transform: `scaleX(${p})` }} /></span>
        <span>下載編譯器 {Math.round(p * 100)}%<span className="code-dim">（{mb(state.done)}／{mb(state.total)}）</span></span>
        <button className="code-cancel with-ico" onClick={cancel}><Icon name="close" size={14} decorative />取消</button>
      </>;
    } else if (state.kind === 'compiling') status = <><span className="code-spin" aria-hidden />編譯中…<button className="code-cancel with-ico" onClick={cancel}><Icon name="close" size={14} decorative />取消</button></>;
    else if (state.kind === 'ok') status = <span className="code-ok with-ico"><Icon name="good" size={14} decorative />編譯成功<span className="code-dim">{(state.ms / 1000).toFixed(1)} 秒・{(state.bytes / 1024).toFixed(0)} KB</span></span>;
    else if (state.kind === 'errors') status = <span className="code-bad with-ico"><Icon name="bad" size={14} decorative />{state.n} 個錯誤，看下面的輸出</span>;
    else if (state.cached === false) status = <span className="code-note" title={`第一次執行 C++ 會下載編譯器（約 ${size}），存在這台電腦的瀏覽器，之後不用再下載。`}>首次執行下載 {size}<span className="code-dim">（編譯器，之後不用再下載）</span></span>;
  }
  return (
    <div className="code-bar">
      <LangSwitch lang={lang} set={set} disabled={busy} />
      <div className="code-status" aria-live="polite">{status}</div>
      {lang === 'cpp' && <span className="code-sim with-ico" title={CPP_NOTE} tabIndex={0} aria-label={CPP_NOTE}><LangIcon name="chip" size={14} />模擬 API</span>}
    </div>
  );
}
