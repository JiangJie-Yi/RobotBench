/**
 * 把 Arduino C++ 接進 Workbench：語言切換、編輯器語法、執行前編譯、錯誤標在行上。
 * 這個檔案在首頁，所以只放狀態；編譯器、C++ 上色、起始程式、錯誤標記都在 actions.ts／editor.ts，用到時才動態載入。
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Compartment } from '@codemirror/state';
import { EditorView } from 'codemirror';
import { python } from '@codemirror/lang-python';
import type { Doc } from '../core/doc.ts';
import type { CppState, Lang } from '../ui/LangSwitch.tsx';

export type CodeFields = Partial<Pick<Doc, 'program' | 'lang' | 'otherProgram'>>;
export const langOf = (d: Pick<Doc, 'lang'>): Lang => (d.lang === 'cpp' ? 'cpp' : 'py');
const actions = () => import('./actions.ts');
const label = (l: Lang) => EditorView.contentAttributes.of({ 'aria-label': l === 'cpp' ? 'Arduino C++ 程式' : 'MicroPython 程式' });

export function useCpp(view: RefObject<EditorView | null>, doc: Doc, code: (f: CodeFields) => void, print: (text: string, bad?: boolean) => void) {
  const lang = langOf(doc);
  const [state, setState] = useState<CppState>({ kind: 'idle', cached: null });
  const conf = useRef({ lang: new Compartment(), lint: new Compartment() }), marked = useRef(false);
  const loadCpp = useCallback(() => import('./editor.ts').then((m) => { view.current?.dispatch({ effects: [conf.current.lang.reconfigure([m.cpp(), label('cpp')]), conf.current.lint.reconfigure(m.lintGutter())] }); }), [view]);
  /** 建立編輯器時用的設定（之後由這個 hook 換語言）；C++ 的上色等編輯器建好再載入 */
  const extensions = useCallback((l: Lang) => {
    if (l === 'cpp') setTimeout(() => void loadCpp(), 0);
    return [conf.current.lang.of(l === 'py' ? [python(), label('py')] : label('cpp')), conf.current.lint.of([])];
  }, [loadCpp]);

  // 換語言時換語法上色；切到 C++ 時看編譯器下載過沒有
  useEffect(() => {
    let live = true;
    if (lang === 'py') { view.current?.dispatch({ effects: [conf.current.lang.reconfigure([python(), label('py')]), conf.current.lint.reconfigure([])] }); setState({ kind: 'idle', cached: null }); }
    else { void loadCpp(); void actions().then((a) => a.compilerCached()).then((c) => live && setState((s) => (s.kind === 'idle' ? { kind: 'idle', cached: c } : s))); }
    return () => { live = false; };
  }, [lang, view, loadCpp]);

  const setLang = useCallback(async (to: Lang) => {
    if (to === lang) return;
    const text = doc.otherProgram ?? (await (await actions()).starter(to, doc.program));
    code({ lang: to, program: text, otherProgram: doc.program });
    const v = view.current;
    if (v) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
  }, [lang, doc.program, doc.otherProgram, code, view]);

  /** 執行前編譯；回傳 WASM，失敗或取消回傳 null（原因已印在輸出區） */
  const prepare = useCallback(async () => {
    const r = await (await actions()).prepare(doc.program, view.current, print, setState);
    marked.current = r.marked;
    return r.wasm;
  }, [doc.program, print, view]);
  const cancel = useCallback(() => void actions().then((a) => a.cancelCompile()), []);

  // 改了程式就把舊的錯誤標記和「編譯成功」拿掉
  useEffect(() => {
    if (marked.current) { marked.current = false; void actions().then((a) => view.current && view.current.dispatch(a.clearErrors(view.current.state))); }
    setState((s) => (s.kind === 'ok' || s.kind === 'errors' ? { kind: 'idle', cached: true } : s));
  }, [doc.program, view]);

  return { lang, setLang, state, prepare, cancel, extensions, busy: state.kind === 'download' || state.kind === 'compiling' };
}
