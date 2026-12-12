/**
 * 執行編好的 Arduino 程式（WASM）。Arduino 的函式接到 sim.hw，和 MicroPython 的 machine 模組用同一套硬體呼叫，
 * 所以同一顆零件、同一支腳得到同樣的物理結果。時間只在硬體呼叫時前進；純運算在模擬裡不花時間。
 *
 * 中斷（attachInterrupt）：真的晶片會立刻打斷程式；這裡在「下一次硬體呼叫」結束時才執行，
 * 長時間純運算時中斷會晚到。每個邊緣都會補送，ISR 裡讀編碼器的腳會拿到那個邊緣當時的電位。
 */
import { Brownout, type Sim } from '../core/sim.ts';
import { SimStop } from '../core/run.ts';
import { BOARDS, type Board } from './boards.ts';

type Exports = { memory: WebAssembly.Memory; _initialize?: () => void; __rb_setup: () => void; __rb_loop: () => void; __rb_isr: (slot: number) => void; __rb_tx_flush?: () => void };
interface Irq { pin: number; mode: number; slot: number; last: Snap | null }
/** 某支腳現在的狀態：電位，以及累計邊緣數（給中斷補送用） */
interface Snap { level: number; edges: number; enc?: { a: number; b: number; count: number } }

const RISING = 1, FALLING = 2, CHANGE = 3, ONLOW = 4, ONHIGH = 5;
const OUTPUT_BIT = 0x02;
/** 單次最多補送多少個中斷，避免一次卡住太久 */
const MAX_IRQ = 20000;

/** 四倍頻計數 c 時的 A、B 相電位（00→10→11→01 循環） */
export function quad(c: number) { const p = ((c % 4) + 4) % 4; return { a: p === 1 || p === 2 ? 1 : 0, b: p >= 2 ? 1 : 0 }; }

/** 給 Arduino 用的硬體介面；拆出來方便測試 */
export class ArduinoHw {
  readonly modes = new Map<number, number>();
  readonly irqs = new Map<number, Irq>();
  private ex: Exports | null = null;
  private inIsr = 0;
  private freeReads = 0;
  private loopStart = 0;
  private line: number[] = [];
  private snap = new Map<number, Snap>();
  constructor(private readonly sim: Sim, private readonly print: (s: string) => void, readonly board: Board = BOARDS.esp32) {}
  bind(ex: Exports) { this.ex = ex; }

  private get callTime(): number { return (this.sim as unknown as { brain: { callTime: number } | null }).brain?.callTime ?? 40; }
  private mem() { return new Uint8Array(this.ex!.memory.buffer); }
  private text(ptr: number, n: number) { return new TextDecoder().decode(this.mem().slice(ptr, ptr + n)); }
  private check(pin: number, out: boolean, what: string) {
    if (!this.board.pins.includes(pin)) throw new Error(`${what}：${this.board.name} 沒有 GPIO${pin} 可以用`);
    if (out && this.board.inputOnly.includes(pin)) throw new Error(`${what}：GPIO${pin} 只能當輸入（${this.board.name}）`);
  }

  /** 某支腳在模擬裡的狀態（不花時間，見 Sim.peek） */
  peek(pin: number): Snap {
    const p = this.sim.peek(pin, this.modes.get(pin) === 0x05);
    return p.count !== undefined ? { level: p.level, edges: p.edges, enc: { ...quad(p.count), count: p.count } } : { level: p.level, edges: p.edges };
  }

  /** 把上次到現在的邊緣補送給 ISR */
  deliver() {
    if (this.inIsr || !this.irqs.size || !this.ex) return;
    for (const irq of this.irqs.values()) {
      const now = this.peek(irq.pin), was = irq.last ?? now;
      irq.last = now;
      const events: Snap[] = [];
      if (now.enc && was.enc) {
        // 編碼器：一格一格走，記下每個邊緣當時 A、B 的電位
        const step = now.enc.count >= was.enc.count ? 1 : -1, phase = irqPhase(this.sim, irq.pin);
        for (let c = was.enc.count; c !== now.enc.count && events.length < MAX_IRQ; c += step) {
          const a = quad(c)[phase], q = quad(c + step), b = q[phase];
          if (a !== b && match(irq.mode, a, b)) events.push({ level: b, edges: c + step, enc: { ...q, count: c + step } });
        }
      } else if (Number.isFinite(now.edges) && Number.isFinite(was.edges)) {
        // 脈衝（引擎轉速）：每個脈衝一上一下
        for (let k = was.edges; k < now.edges && events.length < MAX_IRQ; k++) { const a = k % 2, b = 1 - a; if (match(irq.mode, a, b)) events.push({ level: b, edges: k + 1 }); }
      } else if (now.level !== was.level ? match(irq.mode, was.level, now.level) : (irq.mode === ONLOW && now.level === 0) || (irq.mode === ONHIGH && now.level === 1)) events.push(now);
      for (const ev of events) {
        this.inIsr++;
        if (ev.enc) { for (const w of Object.values(this.sim.planned.circuit.encoders)) if (w.a === irq.pin || w.b === irq.pin) { this.snap.set(w.a!, { level: ev.enc.a, edges: 0 }); this.snap.set(w.b!, { level: ev.enc.b, edges: 0 }); } }
        // 其他腳（轉速脈衝、開關）：ISR 裡讀觸發的那支腳，拿到邊緣當下的電位（實機讀 GPIO 暫存器也是這個值）
        else this.snap.set(irq.pin, { level: ev.level, edges: 0 });
        try { this.ex.__rb_isr(irq.slot); } finally { this.inIsr--; this.snap.clear(); }
      }
    }
  }

  /** 傳給 WebAssembly 的 import（模組名 rb） */
  imports() {
    const hw = this.sim.hw, d = () => this.deliver();
    const after = <T,>(v: T) => { d(); return v; };
    return {
      pin_mode: (pin: number, mode: number) => { this.check(pin, (mode & OUTPUT_BIT) !== 0, 'pinMode'); this.modes.set(pin, mode); },
      pin_write: (pin: number, v: number) => { this.check(pin, true, 'digitalWrite'); hw.pin_write(pin, v); d(); },
      pin_read: (pin: number) => {
        this.check(pin, false, 'digitalRead');
        // ISR 裡讀編碼器的腳：直接給那個邊緣當時的電位（讀 GPIO 暫存器，實機不到 1 µs，不另外算時間）
        const held = this.snap.get(pin);
        if (held) return held.level;
        const r = hw.pin_read(pin, this.modes.get(pin) === 0x05 ? 2 : 0);
        // 編碼器的腳：回傳 A、B 相的實際電位
        const s = this.isEncoderPin(pin) ? this.peek(pin) : null;
        return after(s ? s.level : r);
      },
      pwm_write: (pin: number, duty: number, freq: number) => { this.check(pin, true, 'PWM'); hw.pwm_write(pin, duty, freq); d(); },
      pwm_off: (pin: number) => { hw.pwm_off(pin); d(); },
      adc_read: (pin: number, bits: number) => {
        if (!this.board.adc.includes(pin)) throw new Error(`analogRead：GPIO${pin} 不能讀類比（${this.board.name} 能讀的腳：${this.board.adc.join('、')}）`);
        const h = hw as unknown as { adc_read?: (pin: number) => number };
        // 模擬器有 ADC 時讀電壓換算；沒有時用數位電位（0 或滿刻度），限制寫在 notes/handoff/arduino.md
        const top = 2 ** bits - 1;
        if (h.adc_read) return after(Math.round(Math.max(0, Math.min(1, h.adc_read(pin))) * top));
        if (!this.adcNoted) { this.adcNoted = true; this.flushLine(); this.print(`注意：模擬器還沒有類比電壓，analogRead 只回傳 0 或 ${top}（腳位的數位電位 × 滿刻度）。`); }
        return after(hw.pin_read(pin, 0) ? top : 0);
      },
      sleep_us: (us: number) => { hw.sleep_us(us); d(); },
      ticks_us: () => {
        // 只讀時間不會讓時間前進；一直空等的話，每次多算 1 µs，避免卡死
        const t = hw.ticks_us();
        if (t === this.lastTick) { if (++this.freeReads > 100) { hw.sleep_us(1); d(); } } else { this.freeReads = 0; this.lastTick = t; }
        return t;
      },
      i2c_probe: (sda: number, scl: number, addr: number) => (hw.i2c_probe(sda, scl, addr) ? 1 : 0),
      i2c_read: (sda: number, scl: number, reg: number, n: number, freq: number, out: number) => { const r = hw.i2c_read(sda, scl, reg, n, freq); this.mem().set(r, out); d(); },
      i2c_write: (sda: number, scl: number, reg: number, byte: number, freq: number) => { hw.i2c_write(sda, scl, reg, byte, freq); d(); },
      encoder: (a: number, b: number) => after(hw.encoder(a, b)),
      counter: (pin: number) => after(hw.counter(pin)),
      pulse_us: (pin: number, level: number, timeout: number) => after(hw.pulse_us(pin, level, timeout)),
      uart_write: (tx: number, baud: number, ptr: number, n: number) => {
        this.check(tx, true, 'Serial 傳送腳');
        hw.uart_write(tx, baud, [...this.mem().slice(ptr, ptr + n)].map((x) => x.toString(16).padStart(2, '0')).join('')); d();
      },
      uart_any: (rx: number) => after(hw.uart_any(rx)),
      uart_read: (rx: number, n: number, timeout: number, out: number) => {
        const s = hw.uart_read(rx, n, timeout), bytes = (s.match(/../g) ?? []).map((h) => parseInt(h, 16));
        this.mem().set(bytes, out);
        return after(bytes.length);
      },
      attach_irq: (pin: number, mode: number, slot: number) => { this.check(pin, false, 'attachInterrupt'); this.irqs.set(pin, { pin, mode, slot, last: this.peek(pin) }); },
      detach_irq: (pin: number) => { this.irqs.delete(pin); },
      console: (ptr: number, n: number) => {
        for (const b of this.mem().slice(ptr, ptr + n)) {
          if (b === 10) this.flushLine(); else if (b !== 13) this.line.push(b);
          if (this.line.length > 4000) this.flushLine();
        }
      },
      fail: (ptr: number, n: number) => { throw new Error(this.text(ptr, n)); },
      loop_end: () => {
        // loop() 裡完全沒有硬體呼叫時，算一次呼叫的時間，空的 loop 也會讓時間前進
        if (this.sim.nowUs() === this.loopStart) { hw.sleep_us(this.callTime); d(); }
        this.loopStart = this.sim.nowUs();
      },
    };
  }
  private lastTick = -1;
  private adcNoted = false;
  private isEncoderPin(pin: number) { return Object.values(this.sim.planned.circuit.encoders).some((w) => w.a === pin || w.b === pin); }
  flushLine() { if (!this.line.length) return; this.print(new TextDecoder().decode(new Uint8Array(this.line))); this.line = []; }
  markLoop() { this.loopStart = this.sim.nowUs(); }
  nowNs() { return this.sim.nowUs() * 1000; }
}

function irqPhase(sim: Sim, pin: number): 'a' | 'b' {
  for (const w of Object.values(sim.planned.circuit.encoders)) { if (w.a === pin) return 'a'; if (w.b === pin) return 'b'; }
  return 'a';
}
function match(mode: number, from: number, to: number) {
  return mode === CHANGE || (mode === RISING && !from && to) || (mode === FALLING && from && !to) || (mode === ONLOW && !to) || (mode === ONHIGH && !!to);
}

/** WASI 的最小實作：printf 印到輸出區，其他回傳「不支援」 */
function wasi(hw: ArduinoHw, mem: () => WebAssembly.Memory, need: WebAssembly.ModuleImportDescriptor[]) {
  const out: Record<string, (...a: number[]) => number> = {};
  const console = hw.imports().console;
  for (const i of need) if (i.module === 'wasi_snapshot_preview1') out[i.name] = () => 52; // ENOSYS
  out.fd_write = (fd: number, iovs: number, n: number, written: number) => {
    const v = new DataView(mem().buffer);
    let total = 0;
    for (let k = 0; k < n; k++) { const p = v.getUint32(iovs + k * 8, true), len = v.getUint32(iovs + k * 8 + 4, true); if (fd === 1 || fd === 2) console(p, len); total += len; }
    v.setUint32(written, total, true);
    return 0;
  };
  out.proc_exit = (code: number) => { throw new Error(`程式呼叫了 exit(${code})`); };
  out.fd_close = () => 0;
  out.fd_seek = () => 70; // ESPIPE
  out.fd_fdstat_get = () => 8; // EBADF
  out.environ_sizes_get = (c: number, s: number) => { const v = new DataView(mem().buffer); v.setUint32(c, 0, true); v.setUint32(s, 0, true); return 0; };
  out.environ_get = () => 0;
  out.args_sizes_get = out.environ_sizes_get;
  out.args_get = () => 0;
  out.clock_time_get = (_id: number, _p: bigint | number, t: number) => { new DataView(mem().buffer).setBigUint64(t, BigInt(Math.floor(hw.nowNs())), true); return 0; };
  out.random_get = (buf: number, len: number) => { const m = new Uint8Array(mem().buffer); for (let i = 0; i < len; i++) m[buf + i] = (i * 73 + 41) & 255; return 0; };
  return out;
}

/**
 * 執行使用者程式：setup() 一次，然後 loop() 一直跑，直到出錯或 sim.onStep 丟出 SimStop。回傳錯誤訊息或 null。
 * 介面和 runProgram 一樣，worker 與公差模擬可以直接換用。
 */
export async function runSketch(sim: Sim, wasm: BufferSource | WebAssembly.Module, print: (s: string) => void, board: Board = BOARDS.esp32): Promise<string | null> {
  const mod = wasm instanceof WebAssembly.Module ? wasm : await WebAssembly.compile(wasm);
  const hw = new ArduinoHw(sim, print, board);
  let memory: WebAssembly.Memory | null = null;
  // 物理端丟出的錯誤會穿過 WASM，先記下來才分得清楚
  let stop: unknown = null;
  const guard = <F extends (...a: never[]) => unknown>(f: F) => ((...a: never[]) => { if (stop) throw stop; try { return f(...a); } catch (e) { stop = e; throw e; } }) as F;
  // Serial1／Serial2 寫進緩衝的位元組，在下一個硬體呼叫（會讓時間前進）之前先送出，和實機「寫了就開始傳」一致；
  // 同一段沒有硬體呼叫的連續 write 仍會併成一次 uart_write（時間本來就沒有前進）
  const NO_FLUSH = new Set(['uart_write', 'console', 'fail', 'ticks_us']);
  let ex: Exports | null = null, flushing = false;
  const flushFirst = (k: string, f: (...a: never[]) => unknown) => NO_FLUSH.has(k) ? f : (...a: never[]) => {
    if (ex?.__rb_tx_flush && !flushing) { flushing = true; try { ex.__rb_tx_flush(); } finally { flushing = false; } }
    return f(...a);
  };
  const rb = Object.fromEntries(Object.entries(hw.imports()).map(([k, f]) => [k, flushFirst(k, guard(f as (...a: never[]) => unknown))]));
  const inst = await WebAssembly.instantiate(mod, { rb, wasi_snapshot_preview1: wasi(hw, () => memory!, WebAssembly.Module.imports(mod)) });
  ex = inst.exports as unknown as Exports;
  memory = ex.memory; hw.bind(ex);
  let error: unknown = null;
  try {
    ex._initialize?.();
    hw.markLoop();
    ex.__rb_setup();
    for (;;) ex.__rb_loop();
  } catch (e) { error = e; }
  hw.flushLine();
  const e = stop ?? error;
  if (e === null || e instanceof SimStop) return null;
  if (e instanceof Brownout) return e.message;
  if (e instanceof WebAssembly.RuntimeError) return `程式當掉了：${plainTrap(e.message)}`;
  return e instanceof Error ? e.message : String(e);
}

/** WebAssembly 的錯誤換成白話 */
export function plainTrap(m: string) {
  if (/unreachable/.test(m)) return '執行到不該到的地方（例如函式應該回傳值卻沒有 return）';
  if (/out of bounds/.test(m)) return '讀寫超出記憶體範圍（陣列索引超過大小，或用了無效的指標）';
  if (/divide by zero/.test(m)) return '整數除以 0';
  if (/stack|recursion/i.test(m)) return '堆疊用完（遞迴太深）';
  return m;
}
