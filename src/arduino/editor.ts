/**
 * 編輯器的 C++ 支援：語法上色與錯誤行標記。切到 C++ 時才動態載入，首頁不載。
 * 專案裡沒有 @codemirror/lang-cpp。為了不把 @codemirror/language 的 StreamLanguage、@codemirror/lint
 * 拉進首頁（首頁已經用到這兩個模組的一小部分，打包時會整段併進首頁），這裡只用首頁本來就有的
 * @codemirror/view 與 @codemirror/state：上色用裝飾（Decoration），顏色照 One Dark。
 * 要換成正式套件請看 notes/handoff/arduino.md。
 */
import { EditorState, RangeSetBuilder, StateEffect, StateField, type Extension, type TransactionSpec } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { plainMessage, SKETCH, type Diagnostic } from './sketch.ts';
import './editor.css';

const words = (s: string) => new Set(s.split(' '));
const KEYWORDS = words('if else for while do switch case default break continue return goto sizeof new delete this class struct union enum namespace using typedef template typename public private protected virtual override const constexpr static extern volatile inline auto operator friend explicit mutable nullptr true false try catch throw static_cast reinterpret_cast const_cast dynamic_cast');
const TYPES = words('void bool boolean char short int long float double signed unsigned byte word size_t int8_t uint8_t int16_t uint16_t int32_t uint32_t int64_t uint64_t String');
const ATOMS = words('HIGH LOW INPUT OUTPUT INPUT_PULLUP INPUT_PULLDOWN RISING FALLING CHANGE LED_BUILTIN PI HALF_PI TWO_PI DEG_TO_RAD RAD_TO_DEG DEC HEX BIN OCT SERIAL_8N1 NULL');
const BUILTINS = words('setup loop pinMode digitalWrite digitalRead analogWrite analogRead analogReadResolution analogWriteResolution analogWriteFrequency millis micros delay delayMicroseconds pulseIn attachInterrupt detachInterrupt digitalPinToInterrupt ledcAttach ledcWrite ledcSetup ledcAttachPin ledcWriteTone ledcDetach map constrain min max abs sq sqrt sin cos tan atan2 acos asin fabs pow radians degrees random randomSeed Serial Serial1 Serial2 Wire Servo ESP32Encoder');

export type Tok = 'comment' | 'meta' | 'string' | 'number' | 'keyword' | 'type' | 'atom' | 'builtin' | 'fn' | 'op';
/** 把整份程式切成上色用的片段（[起點, 終點, 種類]）；程式通常只有幾百行，每次改動整份重切 */
export function tokens(src: string): [number, number, Tok][] {
  const out: [number, number, Tok][] = [];
  const re = /(\/\/[^\n]*)|(\/\*[\s\S]*?(?:\*\/|$))|(^[ \t]*#[^\n]*)|("(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?)|((?:0x[\da-f]+|0b[01]+|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)[ulf]*)|([A-Za-z_]\w*)|([+\-*/%=<>!&|^~?:]+)/gim;
  for (let m; (m = re.exec(src)); ) {
    const a = m.index, b = a + m[0].length;
    if (m[1] || m[2]) out.push([a, b, 'comment']);
    else if (m[3]) out.push([a, b, 'meta']);
    else if (m[4]) out.push([a, b, 'string']);
    else if (m[5]) { if (!/\w/.test(src[a - 1] ?? '')) out.push([a, b, 'number']); }
    else if (m[6]) {
      const w = m[6];
      const t: Tok | null = KEYWORDS.has(w) ? 'keyword' : TYPES.has(w) ? 'type' : ATOMS.has(w) ? 'atom' : BUILTINS.has(w) ? 'builtin' : /^\s*\(/.test(src.slice(b, b + 40)) ? 'fn' : null;
      if (t) out.push([a, b, t]);
    } else if (m[7]) out.push([a, b, 'op']);
  }
  return out;
}

const marks = Object.fromEntries((['comment', 'meta', 'string', 'number', 'keyword', 'type', 'atom', 'builtin', 'fn', 'op'] as Tok[]).map((t) => [t, Decoration.mark({ class: `rb-cpp-${t}` })])) as Record<Tok, Decoration>;
function paint(state: EditorState): DecorationSet {
  const b = new RangeSetBuilder<Decoration>();
  for (const [from, to, t] of tokens(state.doc.toString())) if (to > from) b.add(from, to, marks[t]);
  return b.finish();
}
const highlight = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(v: EditorView) { this.decorations = paint(v.state); }
  update(u: ViewUpdate) { if (u.docChanged) this.decorations = paint(u.state); }
}, { decorations: (p) => p.decorations });

/** C++ 上色、註解快捷鍵（Ctrl+/）用的 // 與 /* *\/ */
export const cpp = (): Extension => [highlight, EditorState.languageData.of(() => [{ commentTokens: { line: '//', block: { open: '/*', close: '*/' } }, closeBrackets: { brackets: ['(', '[', '{', "'", '"'] } }])];

// ── 錯誤行標記：整行淡紅底，滑過看訊息
const setMarks = StateEffect.define<DecorationSet>();
const errorField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(v, tr) { for (const e of tr.effects) if (e.is(setMarks)) return e.value; return tr.docChanged ? Decoration.none : v; },
  provide: (f) => EditorView.decorations.from(f),
});
export const lintGutter = (): Extension => errorField;

/** 把編譯錯誤標在編輯器的行上 */
export function markErrors(state: EditorState, list: Diagnostic[]): TransactionSpec {
  const doc = state.doc, byLine = new Map<number, { bad: boolean; text: string[] }>();
  for (const d of list) {
    if (d.file !== SKETCH || d.severity === 'note' || d.line < 1 || d.line > doc.lines) continue;
    const x = byLine.get(d.line) ?? { bad: false, text: [] };
    x.bad ||= d.severity === 'error'; x.text.push(`${d.severity === 'error' ? '錯誤' : '注意'}：${plainMessage(d.message)}`);
    byLine.set(d.line, x);
  }
  const b = new RangeSetBuilder<Decoration>();
  for (const n of [...byLine.keys()].sort((p, q) => p - q)) {
    const x = byLine.get(n)!;
    b.add(doc.line(n).from, doc.line(n).from, Decoration.line({ class: x.bad ? 'rb-err-line' : 'rb-warn-line', attributes: { title: x.text.join('\n') } }));
  }
  const effects: StateEffect<unknown>[] = [setMarks.of(b.finish())];
  if (!state.field(errorField, false)) effects.unshift(StateEffect.appendConfig.of(errorField));
  return { effects };
}
export const clearErrors = (state: EditorState): TransactionSpec => ({ effects: state.field(errorField, false) ? [setMarks.of(Decoration.none)] : [] });
export { plainMessage };
