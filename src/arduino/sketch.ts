/**
 * .ino 前處理（照 Arduino IDE 的做法）：最前面自動加 #include <Arduino.h>，
 * 並在第一個函式前補上函式宣告，所以函式可以寫在用到它的地方後面。
 * 用 #line 讓錯誤訊息的行號對回使用者看到的行。
 */
export const SKETCH = 'sketch.ino';

/** 把註解、字串、字元常數換成空白（保留換行與長度），方便找函式 */
export function blank(src: string) {
  let out = '', i = 0;
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < src.length && src[i] !== '\n') { out += ' '; i++; } continue; }
    if (c === '/' && d === '*') { out += '  '; i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { out += src[i] === '\n' ? '\n' : ' '; i++; } out += i < src.length ? '  ' : ''; i += 2; continue; }
    if (c === '"' || c === "'") {
      out += ' '; i++;
      while (i < src.length && src[i] !== c && src[i] !== '\n') { if (src[i] === '\\') { out += ' '; i++; } out += ' '; i++; }
      out += i < src.length && src[i] === c ? ' ' : ''; if (src[i] === c) i++;
      continue;
    }
    if (c === '#' && (out.length === 0 || /\n\s*$/.test(out.slice(-200)))) { while (i < src.length && src[i] !== '\n') { out += ' '; if (src[i] === '\\' && src[i + 1] === '\n') { out += '\n'; i++; } i++; } continue; }
    out += c; i++;
  }
  return out;
}

/** proto 為 null：不用補宣告（setup、loop 已經在 Arduino.h 宣告） */
export interface Fn { name: string; proto: string | null; line: number }
const SKIP = new Set(['if', 'for', 'while', 'switch', 'return', 'sizeof', 'catch', 'else', 'do']);

/** 找最外層的函式定義 */
export function functions(src: string): Fn[] {
  const b = blank(src), out: Fn[] = [];
  let depth = 0, start = 0, paren = 0;
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (c === '(') paren++;
    else if (c === ')') paren--;
    else if (c === '{') {
      if (depth === 0 && paren === 0) {
        const head = b.slice(start, i).trim();
        const m = /^([A-Za-z_][\w\s\*&:<>,]*?[\s\*&])([A-Za-z_]\w*)\s*\(([^()]*)\)\s*(const)?$/.exec(head.replace(/\s+/g, ' '));
        if (m && !SKIP.has(m[2]) && !/\b(class|struct|union|enum|namespace|typedef|template|operator|static_assert)\b/.test(m[1]) && !m[1].includes('::') && !m[3].includes('=')) {
          const type = m[1].trim();
          if (!/^(return|else|new|delete)$/.test(type)) out.push({ name: m[2], proto: m[2] === 'setup' || m[2] === 'loop' ? null : `${type} ${m[2]}(${m[3].trim()});`, line: src.slice(0, start + b.slice(start, i).search(/\S/)).split('\n').length });
        }
      }
      depth++;
    } else if (c === '}') { depth--; if (depth === 0) start = i + 1; }
    else if (c === ';' && depth === 0) start = i + 1;
  }
  return out;
}

/** 回傳交給 clang 的 C++ 原始碼 */
export function preprocess(src: string): string {
  const fns = functions(src), lines = src.split('\n');
  const head = `#include <Arduino.h>\n#line 1 "${SKETCH}"\n`;
  if (!fns.some((f) => f.proto)) return head + src;
  const at = fns[0].line - 1; // 第一個函式定義開始的那一行（0 起算）
  const protos = fns.flatMap((f) => (f.proto ? [f.proto] : [])).join('\n');
  return head + lines.slice(0, at).join('\n') + (at ? '\n' : '') + protos + `\n#line ${at + 1} "${SKETCH}"\n` + lines.slice(at).join('\n');
}

export interface Diagnostic { line: number; col: number; severity: 'error' | 'warning' | 'note'; message: string; file: string }

const PLAIN: [RegExp, string][] = [
  [/^use of undeclared identifier '(.+)'$/, '「$1」沒有宣告（拼錯字，或少了 #include？）'],
  [/^expected ';'.*$/, '少了分號 ;（通常是這一行或上一行的結尾）'],
  [/^expected '(.)'$/, '這裡少了「$1」'],
  [/^expected expression$/, '這裡應該是一個運算式'],
  [/^'(.+)' file not found$/, '找不到函式庫「$1」（模擬器只提供 Arduino.h、Wire.h、Servo.h、ESP32Servo.h、ESP32Encoder.h）'],
  [/^no matching function for call to '(.+)'$/, '「$1」的參數不對'],
  [/^unknown type name '(.+)'$/, '不認得型別「$1」'],
  [/^redefinition of '(.+)'$/, '「$1」定義了兩次'],
  [/^use of undeclared identifier$/, '用了沒有宣告的名稱'],
  [/^extraneous closing brace \('}'\)$/, '多了一個 }'],
];
/** 把 clang 的英文訊息換成白話（原文放括號裡） */
export function plainMessage(m: string) {
  for (const [re, zh] of PLAIN) if (re.test(m)) return `${m.replace(re, zh)}（${m}）`;
  return m;
}

/** 解析 clang 的輸出 */
export function parseDiagnostics(text: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const l of text.split('\n')) {
    const m = /^(?:.*[\\/])?([^\\/:]+):(\d+):(\d+): (error|warning|note|fatal error): (.*)$/.exec(l.trim());
    if (m) out.push({ file: m[1], line: +m[2], col: +m[3], severity: m[4] === 'fatal error' ? 'error' : (m[4] as Diagnostic['severity']), message: m[5] });
    else if (/wasm-ld: error: .*undefined symbol: (\S+)/.test(l)) out.push({ file: '', line: 0, col: 0, severity: 'error', message: `找不到函式「${/undefined symbol: (\S+)/.exec(l)![1]}」的內容（只有宣告、沒有寫出來？）` });
  }
  return out;
}
