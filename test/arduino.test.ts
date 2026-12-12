/**
 * Arduino C++（模擬 API）：和 MicroPython 版用同一套硬體呼叫，物理結果要一致。
 * 用 Node 版的 @yowasp/clang 真的編譯；第一次會載入編譯器（幾秒）。
 */
import { describe, expect, test } from 'vitest';
import loadMujoco from '@mujoco/mujoco';
import { loadMicroPython } from '@micropython/micropython-webassembly-pyscript/micropython.mjs';
import { commands } from '@yowasp/clang';
import { runProgram, runTrial, SimStop } from '../src/core/run.ts';
import { plan, Sim } from '../src/core/sim.ts';
import { carDoc } from '../src/examples/car.ts';
import { armDoc } from '../src/examples/arm.ts';
import { BOARDS } from '../src/arduino/boards.ts';
import { runSketch } from '../src/arduino/runtime.ts';
import { parseDiagnostics } from '../src/arduino/sketch.ts';
import { clangArgs, sourceTree } from '../src/arduino/toolchain.ts';
import carIno from '../src/programs/car.ino?raw';
import armIno from '../src/programs/arm.ino?raw';

const mj = await loadMujoco();

async function build(src: string) {
  let log = '';
  const dec = new TextDecoder(), o = (b: Uint8Array | null) => { if (b) log += dec.decode(b); };
  try {
    const f = await commands['clang++'](clangArgs(BOARDS.esp32), sourceTree(src), { stdout: o, stderr: o, fetchProgress: () => {} }) as Record<string, unknown>;
    return { wasm: f['sketch.wasm'] as Uint8Array, log };
  } catch { return { wasm: null, log }; }
}
async function wasmOf(src: string) { const r = await build(src); if (!r.wasm) throw new Error(r.log); return r.wasm; }
const sketch = (wasm: Uint8Array) => (sim: Sim, print: (s: string) => void) => runSketch(sim, wasm, print);

/** 記下每一次硬體呼叫（名稱、參數、當時的模擬時間），比對兩種語言是否呼叫得一模一樣 */
function traced(sim: Sim) {
  const log: string[] = [], hw = sim.hw as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (const k of Object.keys(hw)) { const f = hw[k]; hw[k] = (...a) => { const r = f(...a); log.push(`${k}(${a.map((x) => (typeof x === 'number' ? +x.toFixed(6) : x)).join(',')})=${JSON.stringify(r)}@${sim.nowUs().toFixed(3)}`); return r; }; }
  return log;
}
async function runFor(doc: ReturnType<typeof carDoc>, us: number, go: (sim: Sim, print: (s: string) => void) => Promise<string | null>) {
  const sim = new Sim(mj, plan(mj, doc), 1, false), out: string[] = [], log = traced(sim);
  sim.onStep = () => { if (sim.timeUs >= us) throw new SimStop(); };
  const error = await go(sim, (s) => out.push(s));
  const res = { error, out, log, t: sim.timeUs, tilt: sim.stats.maxTilt };
  sim.dispose();
  return res;
}

describe('和 MicroPython 呼叫同一套硬體', () => {
  test('腳位、PWM、I2C、編碼器、時間：呼叫順序、參數、時間完全一樣', async () => {
    const py = `from machine import Pin, PWM, I2C, Encoder
import time
a = Pin(25, Pin.OUT, value=0)
p = PWM(Pin(27), freq=1000, duty_u16=0)
i2c = I2C(0, scl=Pin(22), sda=Pin(21), freq=400000)
print(i2c.readfrom_mem(0x6B, 0x0F, 1)[0])
i2c.writeto_mem(0x6B, 0x10, bytes([0x60]))
e = Encoder(0, Pin(34, Pin.IN), Pin(35, Pin.IN), phases=4)
t0 = time.ticks_us()
for i in range(20):
    a.value(i % 2)
    p.duty_u16(i * 3000)
    d = i2c.readfrom_mem(0x6B, 0x22, 12)
    print(e.value(), d[2])
    time.sleep_us(700)
print(time.ticks_diff(time.ticks_us(), t0))
`;
    const ino = `#include <Wire.h>
#include <ESP32Encoder.h>
ESP32Encoder e;
void setup() {
  Serial.begin(115200);
  pinMode(25, OUTPUT); digitalWrite(25, LOW);
  analogWriteResolution(16); analogWrite(27, 0);
  Wire.begin(21, 22, 400000);
  Wire.beginTransmission(0x6B); Wire.write(0x0F); Wire.endTransmission(false); Wire.requestFrom(0x6B, 1);
  Serial.println(Wire.read());
  Wire.beginTransmission(0x6B); Wire.write(0x10); Wire.write(0x60); Wire.endTransmission();
  e.attachFullQuad(34, 35);
  unsigned long t0 = micros();
  for (int i = 0; i < 20; i++) {
    digitalWrite(25, i % 2);
    analogWrite(27, i * 3000);
    Wire.beginTransmission(0x6B); Wire.write(0x22); Wire.endTransmission(false); Wire.requestFrom(0x6B, 12);
    uint8_t d[12]; for (int k = 0; k < 12; k++) d[k] = Wire.read();
    Serial.printf("%ld %d\\n", (long)e.getCount(), d[2]);
    delayMicroseconds(700);
  }
  Serial.println(micros() - t0);
}
void loop() { delay(1000); }
`;
    const doc = carDoc(), wasm = await wasmOf(ino);
    const a = await runFor(doc, 30_000, (sim, print) => runProgram(loadMicroPython, sim, py, print));
    const b = await runFor(doc, 30_000, sketch(wasm));
    expect(a.error).toBeNull(); expect(b.error).toBeNull();
    expect(b.out).toEqual(a.out);
    // C++ 多一次 sleep_us（loop 裡的 delay(1000)）之後才停，前面要一模一樣。
    // 唯一換算：ESP32 的責任比是 duty ÷ 2^位元（esp32-hal-ledc.c 的 max_duty = 1 << 位元），模擬的 duty_u16 是 ÷ 65535，
    // 所以 16 位元 analogWrite(v) 送出 v × 65535 ÷ 65536；換回 v 再比
    const asCount = (l: string) => l.replace(/^pwm_write\((\d+),([\d.e+-]+),/, (_, pin, d) => `pwm_write(${pin},${Math.round(+d * 65536 / 65535)},`);
    expect(b.log.slice(0, a.log.length).map(asCount)).toEqual(a.log);
    expect(a.log.length).toBeGreaterThan(60);
  }, 120000);
});

describe('範例：Arduino 版和 MicroPython 版的物理結果', () => {
  test('平衡車：都站得住，傾角、漂移、速度接近', async () => {
    const p = plan(mj, carDoc()), wasm = await wasmOf(carIno);
    const py = await runTrial(mj, loadMicroPython, p, 1, false);
    const cc = await runTrial(mj, loadMicroPython, p, 1, false, undefined, sketch(wasm));
    expect([cc.error, cc.failedAt, cc.ok]).toEqual([null, null, true]);
    expect([py.error, py.failedAt, py.ok]).toEqual([null, null, true]);
    // 差別只在 PWM 解析度：C++ 版照實機用 11 位元（ESP32 在 20 kHz 的上限），Python 版的模擬是 16 位元。
    // 責任比最多差 1/2048（0.05%），回授會把這點差異修掉。2026-12-12 實測：傾角差 0.007°、漂移差 0.1 mm、速度差 0.002 m/s、峰值電流差 1%。
    // 容許值取實測的約 10 倍：傾角 0.1°、漂移 2 mm、速度 0.01 m/s、峰值電流 5%
    expect(Math.abs(cc.maxTiltDeg - py.maxTiltDeg)).toBeLessThan(0.1);
    expect(Math.abs(cc.maxDrift - py.maxDrift)).toBeLessThan(0.002);
    expect(Math.abs(cc.topSpeed - py.topSpeed)).toBeLessThan(0.01);
    expect(Math.abs(cc.peakCurrent / py.peakCurrent - 1)).toBeLessThan(0.05);
    expect(cc.log[0]).toBe(py.log[0]);
  }, 180000);
  test('手臂：都夾得起來（PASS），輸出一樣', async () => {
    const p = plan(mj, armDoc()), wasm = await wasmOf(armIno);
    const py = await runTrial(mj, loadMicroPython, p, 1, false);
    const cc = await runTrial(mj, loadMicroPython, p, 1, false, undefined, sketch(wasm));
    expect([cc.error, cc.failedAt, cc.passed, cc.ok]).toEqual([null, null, true, true]);
    expect([py.passed, py.ok]).toEqual([true, true]);
    expect(cc.log).toEqual(py.log);
    // 唯一的差別：MicroPython 的 dict 不照插入順序，move_all 送出的伺服順序是 4、1、2、3，C++ 版照寫的順序 1、2、3、4；
    // settle() 讀角度的順序也跟著不同，每次讀取時間差 40 µs 的倍數。2026-12-12 實測峰值電流相同、RMS 扭力最多差 1.1%（腕），容許 3%
    expect(Math.abs(cc.peakCurrent / py.peakCurrent - 1)).toBeLessThan(0.01);
    for (const [i, x] of py.parts.entries()) { expect(cc.parts[i].id).toBe(x.id); expect(Math.abs(cc.parts[i].rmsTorque / x.rmsTorque - 1)).toBeLessThan(0.03); }
  }, 180000);
});

describe('Arduino API', () => {
  test('只能輸入的腳不能當輸出（和 MicroPython 一樣擋下來）', async () => {
    const r = await runFor(carDoc(), 10_000, sketch(await wasmOf('void setup() { pinMode(34, OUTPUT); }\nvoid loop() {}')));
    expect(r.error).toContain('GPIO34 只能當輸入');
  }, 60000);
  test('ledcAttach 的位元數超過 ESP32 能做的就失敗', async () => {
    const r = await runFor(carDoc(), 10_000, sketch(await wasmOf('void setup() { ledcAttach(27, 20000, 12); }\nvoid loop() {}')));
    expect(r.error).toContain('ledcAttach');
  }, 60000);
  test('analogWrite 預設 1 kHz、8 位元；Servo 是 50 Hz、544～2400 µs', async () => {
    const r = await runFor(carDoc(), 10_000, sketch(await wasmOf('#include <Servo.h>\nServo s;\nvoid setup() { analogWrite(27, 128); s.attach(13); s.write(90); s.writeMicroseconds(1000); }\nvoid loop() { delay(1000); }')));
    expect(r.log.filter((l) => l.startsWith('pwm_write')).map((l) => l.split('=')[0])).toEqual([`pwm_write(27,${+(128 * 65535 / 256).toFixed(6)},1000)`, `pwm_write(13,${+(1472 * 50 / 1e6 * 65535).toFixed(6)},50)`, `pwm_write(13,${+(1000 * 50 / 1e6 * 65535).toFixed(6)},50)`]);
  }, 60000);
  test('ISR 裡讀轉速腳拿到邊緣當下的電位（RISING → 1）', async () => {
    const { vehicleDoc } = await import('../src/examples/vehicle.ts');
    const ino = 'volatile long hi = 0, lo = 0;\nvoid IRAM_ATTR isr() { if (digitalRead(34)) hi++; else lo++; }\nvoid us(int pin, double u) { ledcAttach(pin, 100, 16); ledcWrite(pin, (uint32_t)(u * 100 / 1e6 * 65536)); }\nvoid setup() { Serial.begin(115200); us(25, 1000); us(32, 1000); us(33, 1100); us(18, 1300); us(19, 1500); pinMode(26, OUTPUT); pinMode(27, OUTPUT); pinMode(34, INPUT); attachInterrupt(34, isr, RISING); digitalWrite(26, HIGH); digitalWrite(27, HIGH); delay(1500); Serial.printf("%ld %ld\\n", hi, lo); }\nvoid loop() { delay(1000); }';
    const wasm = await wasmOf(ino);
    const r = await runFor(vehicleDoc(), 1_600_000, sketch(wasm));
    expect(r.error).toBeNull();
    const [hi, lo] = r.out[0].split(' ').map(Number);
    expect(hi).toBeGreaterThan(0); expect(lo).toBe(0);
  }, 120000);
  test('Stream 照 Arduino 核心：parseInt 讀到非數字就停，後面的留著；map() 輸入範圍是 0 回傳 −1', async () => {
    // 假的 UART：一開始就收到 "12,34 x-5.25\n"
    const feed = (sim: Sim) => {
      const q = [...'12,34 x-5.25\n'].map((c) => c.charCodeAt(0)), hw = sim.hw as unknown as Record<string, unknown>;
      hw.uart_any = () => q.length;
      hw.uart_read = (_rx: number, n: number) => q.splice(0, n).map((x) => x.toString(16).padStart(2, '0')).join('');
    };
    const ino = 'void setup() { Serial.begin(115200); Serial2.begin(115200); Serial2.setTimeout(5); long a = Serial2.parseInt(); long b = Serial2.parseInt(); float f = Serial2.parseFloat(); Serial.println(a); Serial.println(b); Serial.println(f); Serial.println(Serial2.parseInt()); Serial.println(map(5, 3, 3, 0, 100)); Serial.println(map(5, 0, 10, 0, 100)); }\nvoid loop() { delay(1000); }';
    const wasm = await wasmOf(ino);
    const r = await runFor(carDoc(), 100_000, (sim, print) => { feed(sim); return runSketch(sim, wasm, print); });
    expect(r.error).toBeNull();
    expect(r.out).toEqual(['12', '34', '-5.25', '0', '-1', '50']);
  }, 60000);
  test('I2C 位址沒有裝置時 endTransmission 回傳 2；Serial 的數字格式', async () => {
    const r = await runFor(carDoc(), 10_000, sketch(await wasmOf('#include <Wire.h>\nvoid setup() { Serial.begin(115200); Wire.begin(); Wire.beginTransmission(0x68); Serial.println(Wire.endTransmission()); Serial.println(3.14159); Serial.println(3.14159, 4); Serial.println(255, HEX); Serial.println(-7); String s = String("a") + 5; Serial.println(s); }\nvoid loop() { delay(1000); }')));
    expect(r.out).toEqual(['2', '3.14', '3.1416', 'FF', '-7', 'a5']);
  }, 60000);
  test('空的 loop 也會讓時間前進；只讀 millis 空等也不會卡死', async () => {
    const r = await runFor(carDoc(), 50_000, sketch(await wasmOf('void setup() { unsigned long t = millis(); while (millis() - t < 5) {} }\nvoid loop() {}')));
    expect(r.error).toBeNull(); expect(r.t).toBeGreaterThanOrEqual(50_000);
  }, 60000);
  test('attachInterrupt：編碼器的邊緣在下一次硬體呼叫時補送，自己數的和 ESP32Encoder 一樣', async () => {
    const ino = `#include <ESP32Encoder.h>
volatile long n = 0;
ESP32Encoder e;
void IRAM_ATTR onA() { n += digitalRead(34) == digitalRead(35) ? -1 : 1; }
void IRAM_ATTR onB() { n += digitalRead(34) == digitalRead(35) ? 1 : -1; }
void setup() {
  Serial.begin(115200);
  pinMode(25, OUTPUT); pinMode(26, OUTPUT); digitalWrite(25, HIGH); digitalWrite(26, LOW); analogWrite(27, 200);
  e.attachFullQuad(34, 35);
  attachInterrupt(digitalPinToInterrupt(34), onA, CHANGE);
  attachInterrupt(digitalPinToInterrupt(35), onB, CHANGE);
}
void loop() {
  delay(20);
  if (millis() > 300) { Serial.printf("%ld %ld\\n", n, (long)e.getCount()); analogWrite(27, 0); while (true) delay(1000); }
}`;
    const r = await runFor(carDoc(), 400_000, sketch(await wasmOf(ino)));
    expect(r.error).toBeNull();
    const [mine, enc] = r.out[0].split(' ').map(Number);
    expect(Math.abs(enc)).toBeGreaterThan(50);
    expect(Math.abs(mine - enc)).toBeLessThanOrEqual(1);
  }, 60000);
  test('編譯錯誤的行號對回使用者寫的那一行', async () => {
    const r = await build('// 第一行\nvoid setup() {\n  int x = 1\n}\nvoid loop() { helper(); }\nvoid helper() {}\n');
    expect(r.wasm).toBeNull();
    const d = parseDiagnostics(r.log).filter((x) => x.severity === 'error');
    expect(d[0]).toMatchObject({ file: 'sketch.ino', line: 3 });
  }, 60000);
});
