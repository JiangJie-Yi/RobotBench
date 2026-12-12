// 驗收 Arduino C++（模擬 API）交接：notes/handoff/arduino.md
import { describe, expect, test } from 'vitest';
import loadMujoco from '@mujoco/mujoco';
import { commands } from '@yowasp/clang';
import { SimStop } from '../../src/core/run.ts';
import { plan, Sim } from '../../src/core/sim.ts';
import { carDoc } from '../../src/examples/car.ts';
import { BOARDS } from '../../src/arduino/boards.ts';
import { runSketch } from '../../src/arduino/runtime.ts';
import { clangArgs, sourceTree } from '../../src/arduino/toolchain.ts';

const mj = await loadMujoco();
async function wasmOf(src: string) {
  let log = '';
  const dec = new TextDecoder(), o = (b: Uint8Array | null) => { if (b) log += dec.decode(b); };
  try {
    const f = await commands['clang++'](clangArgs(BOARDS.esp32), sourceTree(src), { stdout: o, stderr: o, fetchProgress: () => {} }) as Record<string, unknown>;
    return f['sketch.wasm'] as Uint8Array;
  } catch { throw new Error(log); }
}
/** 跑 us 微秒，記下每次硬體呼叫 [名稱, 參數, 呼叫後的模擬時間 µs] */
async function run(src: string, us: number) {
  const wasm = await wasmOf(src), sim = new Sim(mj, plan(mj, carDoc()), 1, false), calls: [string, number[], number][] = [];
  const hw = sim.hw as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (const k of Object.keys(hw)) { const f = hw[k]; hw[k] = (...a) => { const r = f(...a); calls.push([k, a.filter((x) => typeof x === 'number') as number[], sim.nowUs()]); return r; }; }
  sim.onStep = () => { if (sim.timeUs >= us) throw new SimStop(); };
  const out: string[] = [];
  const error = await runSketch(sim, wasm, (s) => out.push(s));
  sim.dispose();
  return { error, calls, out };
}
const lastPwm = (calls: [string, number[], number][], pin: number) => calls.filter(([k, a]) => k === 'pwm_write' && a[0] === pin).at(-1)?.[1];

describe('R-019 LEDC 改頻率、2.x 的 ledcWriteTone 沒有送到腳上', () => {
  test('ledcChangeFrequency 之後腳上的頻率要立刻變（實機改的是計時器）', async () => {
    const r = await run('void setup() { ledcAttach(27, 1000, 8); ledcWrite(27, 128); ledcChangeFrequency(27, 2000, 8); delay(5); }\nvoid loop() { delay(10); }', 20_000);
    expect(r.error).toBeNull();
    expect(lastPwm(r.calls, 27)?.[2]).toBe(2000);
  }, 60000);
  test('2.x 寫法 ledcSetup＋ledcAttachPin＋ledcWriteTone(通道, 440) 要讓腳上出 440 Hz', async () => {
    const r = await run('void setup() { ledcSetup(0, 1000, 8); ledcAttachPin(27, 0); ledcWriteTone(0, 440); delay(5); }\nvoid loop() { delay(10); }', 20_000);
    expect(r.error).toBeNull();
    expect(lastPwm(r.calls, 27)?.[2]).toBe(440);
  }, 60000);
});

describe('R-020 ESP32 的 PWM 責任比是 duty ÷ 2^位元，不是 ÷ (2^位元 − 1)', () => {
  test('analogWrite(27, 128)（8 位元）＝ 50.0%', async () => {
    const r = await run('void setup() { analogWrite(27, 128); delay(5); }\nvoid loop() { delay(10); }', 20_000);
    expect(r.error).toBeNull();
    expect(lastPwm(r.calls, 27)![1] / 65535).toBeCloseTo(0.5, 4);
  }, 60000);
  // arduino-esp32 master esp32-hal-ledc.c：max_duty = 1 << resolution，duty > max_duty 才夾；所以 ledcWrite 的 255（8 位元）= 255/256，256 才是全開
  test('ledcWrite(27, 255)（8 位元）＝ 255/256；ledcWrite(27, 256) ＝ 全開', async () => {
    const a = await run('void setup() { ledcAttach(27, 1000, 8); ledcWrite(27, 255); delay(5); }\nvoid loop() { delay(10); }', 20_000);
    expect(lastPwm(a.calls, 27)![1] / 65535).toBeCloseTo(255 / 256, 4);
    const b = await run('void setup() { ledcAttach(27, 1000, 8); ledcWrite(27, 256); delay(5); }\nvoid loop() { delay(10); }', 20_000);
    expect(lastPwm(b.calls, 27)![1]).toBe(65535);
  }, 60000);
  test('analogWrite(27, 255)（8 位元）仍是全開（analogWrite 把最大值對到 max_duty）', async () => {
    const r = await run('void setup() { analogWrite(27, 255); delay(5); }\nvoid loop() { delay(10); }', 20_000);
    expect(lastPwm(r.calls, 27)![1]).toBe(65535);
  }, 60000);
});

describe('R-021 Serial2.write(單一位元組) 要在呼叫當下送出，不能等到下一次讀取或 loop 結束', () => {
  test('write(0xFF) 後 delay(50)：uart_write 要發生在 delay 之前', async () => {
    const r = await run('void setup() { Serial2.begin(1000000); Serial2.write((uint8_t)0xFF); delay(50); Serial2.write((uint8_t)0xFE); }\nvoid loop() { delay(100); }', 120_000);
    expect(r.error).toBeNull();
    const w = r.calls.findIndex(([k]) => k === 'uart_write'), s = r.calls.findIndex(([k, a]) => k === 'sleep_us' && a[0] === 50000);
    expect(w).toBeGreaterThanOrEqual(0);
    expect(w).toBeLessThan(s);
  }, 60000);
});

describe('R-022 板子寫「Arduino core 3.x」，Serial1／Serial2 預設腳位卻是 2.x 的', () => {
  // arduino-esp32 master cores/esp32/HardwareSerial.h（CONFIG_IDF_TARGET_ESP32）：RX1 26、TX1 27、RX2 4、TX2 25
  test('ESP32 預設：Serial1 = RX26／TX27，Serial2 = RX4／TX25', async () => {
    const b = BOARDS.esp32;
    expect([b.rx1, b.tx1, b.rx2, b.tx2]).toEqual([26, 27, 4, 25]);
  });
  test('Serial1 預設腳位不能是 GPIO 9／10（接快閃記憶體，板子設定自己也列為不能用）', () => {
    const b = BOARDS.esp32;
    expect(b.pins).toContain(b.rx1); expect(b.pins).toContain(b.tx1);
  });
});

describe('R-023 升級 @yowasp/clang 後，舊版本的 104 MB 快取永遠不會刪', () => {
  test('程式裡要有清掉舊 robotbench-clang-* 快取的地方', async () => {
    const fs = await import('node:fs');
    const src = ['compile.ts', 'compiler.worker.ts', 'toolchain.ts', 'constants.ts'].map((f) => fs.readFileSync(`src/arduino/${f}`, 'utf8')).join('\n');
    expect(/caches\.keys\(\)[\s\S]*caches\.delete|caches\.delete/.test(src)).toBe(true);
  });
});

describe('驗收：讀檔時 lang／otherProgram 的壞值要擋下（應通過）', async () => {
  const { emptyDoc, fromJson, toJson } = await import('../../src/core/doc.ts');
  const load = (x: Record<string, unknown>) => fromJson(JSON.stringify({ ...emptyDoc(), ...x }));
  test('cpp 與字串保留，來回存讀不變', () => {
    const d = load({ lang: 'cpp', otherProgram: 'print(1)' });
    expect([d.lang, d.otherProgram]).toEqual(['cpp', 'print(1)']);
    const e = fromJson(toJson(d));
    expect([e.lang, e.otherProgram]).toEqual(['cpp', 'print(1)']);
  });
  test('壞值被丟掉', () => {
    for (const lang of ['js', 'CPP', 1, null, {}]) expect(load({ lang }).lang).toBeUndefined();
    for (const otherProgram of [1, null, {}, ['a']]) expect(load({ otherProgram }).otherProgram).toBeUndefined();
  });
});
