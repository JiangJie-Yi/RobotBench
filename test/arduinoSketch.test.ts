import { describe, expect, test } from 'vitest';
import { functions, parseDiagnostics, plainMessage, preprocess } from '../src/arduino/sketch.ts';
import { quad } from '../src/arduino/runtime.ts';

describe('.ino 前處理', () => {
  test('自動加 Arduino.h，並在第一個函式前補宣告', () => {
    const src = 'int led = 2;\n// 註解 void fake() {}\nvoid setup() { blink(3); }\nvoid loop() {}\nvoid blink(int n) {\n  for (int i = 0; i < n; i++) {}\n}\nstatic float half(float x) { return x / 2; }\n';
    const out = preprocess(src);
    expect(out.startsWith('#include <Arduino.h>\n#line 1 "sketch.ino"\n')).toBe(true);
    expect(functions(src).map((f) => f.proto)).toEqual([null, null, 'void blink(int n);', 'static float half(float x);']);
    // 宣告插在 setup 前面，之後用 #line 3 接回原本的行號
    expect(out).toContain('int led = 2;\n// 註解 void fake() {}\nvoid blink(int n);\nstatic float half(float x);\n#line 3 "sketch.ino"\nvoid setup()');
  });
  test('class、struct、有預設參數、字串裡的大括號都不當成函式', () => {
    const src = 'struct M { void go() {} };\nclass B { public: int f(int x) { return x; } };\nvoid g(int x = 1) {}\nconst char* s = "void h() {";\nvoid setup() {}\nvoid loop() {}\n';
    expect(functions(src).map((f) => f.name)).toEqual(['setup', 'loop']);
  });
});

describe('編譯錯誤', () => {
  test('解析 clang 的訊息，行號對回 .ino', () => {
    const d = parseDiagnostics("sketch.ino:4:3: error: use of undeclared identifier 'fooo'\nIn file included from sketch.cpp:1:\nsketch.ino:9:1: warning: unused variable 'x' [-Wunused-variable]\nwasm-ld: error: sketch.o: undefined symbol: helper()\n");
    expect(d.map((x) => [x.file, x.line, x.col, x.severity])).toEqual([['sketch.ino', 4, 3, 'error'], ['sketch.ino', 9, 1, 'warning'], ['', 0, 0, 'error']]);
    expect(d[2].message).toContain('helper()');
  });
  test('常見錯誤換成白話，原文留在括號裡', () => {
    expect(plainMessage("use of undeclared identifier 'fooo'")).toBe("「fooo」沒有宣告（拼錯字，或少了 #include？）（use of undeclared identifier 'fooo'）");
    expect(plainMessage("expected ';' at end of declaration")).toContain('少了分號');
    expect(plainMessage('something else')).toBe('something else');
  });
});

test('編碼器四倍頻計數對應的 A、B 相電位', () => {
  expect([0, 1, 2, 3, 4, -1].map((c) => { const q = quad(c); return `${q.a}${q.b}`; })).toEqual(['00', '10', '11', '01', '00', '01']);
});
