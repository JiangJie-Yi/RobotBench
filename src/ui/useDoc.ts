import { useCallback, useState } from 'react';
import type { Doc } from '../core/doc.ts';
import { applyVars } from '../core/vars.ts';

interface State { past: Doc[]; doc: Doc; future: Doc[]; tag: string | null; at: number }
/** 復原與重做。同一個 tag 在一秒內連續改，只算一步（拖曳不限時間）；程式文字由編輯器自己復原，不放進來（程式語言也跟著程式，不放進來） */
const codeOf = (d: Doc) => ({ program: d.program, lang: d.lang, otherProgram: d.otherProgram });
export function useDoc(first: Doc) {
  const [s, set] = useState<State>({ past: [], doc: first, future: [], tag: null, at: 0 });
  const change = useCallback((f: (d: Doc) => Doc, tag?: string) => {
    const now = performance.now();
    set((o) => {
      // 變數與左右對稱在每次編輯後重算；算式綁住的欄位和跟著對稱的零件會被蓋回
      const next = f(o.doc);
      if (next === o.doc) return o; // 沒有實際改動：不多一步復原，也不清掉重做
      const doc = applyVars(next).doc;
      const join = tag !== undefined && tag === o.tag && (tag.startsWith('drag') || now - o.at < 1000);
      return { past: join ? o.past : [...o.past.slice(-99), o.doc], doc, future: [], tag: tag ?? null, at: now };
    });
  }, []);
  const undo = useCallback(() => set((o) => (o.past.length ? { past: o.past.slice(0, -1), doc: { ...o.past[o.past.length - 1], ...codeOf(o.doc) }, future: [o.doc, ...o.future], tag: null, at: 0 } : o)), []);
  const redo = useCallback(() => set((o) => (o.future.length ? { past: [...o.past, o.doc], doc: { ...o.future[0], ...codeOf(o.doc) }, future: o.future.slice(1), tag: null, at: 0 } : o)), []);
  const program = useCallback((text: string) => set((o) => (o.doc.program === text ? o : { ...o, doc: { ...o.doc, program: text } })), []);
  /** 換程式語言：程式、語言、另一種語言的程式一起換，不進復原 */
  const code = useCallback((f: Partial<Pick<Doc, 'program' | 'lang' | 'otherProgram'>>) => set((o) => ({ ...o, doc: { ...o.doc, ...f } })), []);
  const open = useCallback((doc: Doc) => set({ past: [], doc, future: [], tag: null, at: 0 }), []);
  return { doc: s.doc, change, undo, redo, program, code, open, canUndo: s.past.length > 0, canRedo: s.future.length > 0 };
}
