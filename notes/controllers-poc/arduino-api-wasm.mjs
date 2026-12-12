// 套件不裝進專案：在專案外的資料夾 npm i 後，用環境變數 POC_MODULES 指向那裡的 node_modules。
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
const mod = async (n) => createRequire(`${process.env.POC_MODULES}/_.js`)(n);
const { runClang } = await mod("@yowasp/clang");
const sketch = `
#include "Arduino.h"
const int PWM_PIN = 5, ENC_PIN = 2;
volatile long ticks = 0;
void onTick() { ticks++; }
void setup() { pinMode(ENC_PIN, INPUT_PULLUP); attachInterrupt(digitalPinToInterrupt(ENC_PIN), onTick, RISING); }
void loop() {
  static unsigned long last = 0;
  analogWrite(PWM_PIN, millis() < 1000 ? 255 : 128);
  if (millis() - last >= 200) { last = millis(); Serial_print_ul(millis()); Serial_print_ul(ticks); }
  delay(10);
  if (millis() > 2000) halt();
}`;
const header = `#pragma once
#define IMPORT(n) __attribute__((import_module("hw"), import_name(#n)))
extern "C" {
IMPORT(pin_mode) void pinMode(int, int);
IMPORT(analog_write) void analogWrite(int, int);
IMPORT(delay_us) void delayMicroseconds(unsigned);
IMPORT(micros) unsigned long micros();
IMPORT(attach) void attach_irq(int pin, int mode, int slot);
IMPORT(print_ul) void Serial_print_ul(unsigned long);
IMPORT(halt) void halt();
}
#define INPUT_PULLUP 2
#define RISING 3
inline int digitalPinToInterrupt(int p){return p;}
inline void delay(unsigned long ms){ delayMicroseconds(ms*1000); }
inline unsigned long millis(){ return micros()/1000; }
typedef void (*isr_t)();
extern isr_t __isr[8];
inline void attachInterrupt(int irq, isr_t f, int mode){ for(int i=0;i<8;i++) if(!__isr[i]){ __isr[i]=f; attach_irq(irq,mode,i); return;} }
void setup(); void loop();
`;
const runtime = `#include "Arduino.h"
isr_t __isr[8];
extern "C" __attribute__((export_name("run_isr"))) void run_isr(int slot){ __isr[slot](); }
extern "C" __attribute__((export_name("arduino_setup"))) void arduino_setup(){ setup(); }
extern "C" __attribute__((export_name("arduino_loop"))) void arduino_loop(){ loop(); }`;
let t0 = performance.now();
const out = await runClang(['clang++','--target=wasm32','-O2','-nostdlib','-fno-exceptions','-fno-rtti','-Wl,--no-entry','-Wl,--allow-undefined','sketch.cpp','runtime.cpp','-o','s.wasm'], {'sketch.cpp':sketch,'runtime.cpp':runtime,'Arduino.h':header});
const tc = performance.now()-t0;
// --- 模擬側：一顆直流馬達＋編碼器，物理每 100 µs 一步，時間只在硬體呼叫時前進
const STEP=100; let t=0, debt=0, duty=0, w=0, angle=0, lastEdge=0, irqs=[], inst, halted=false, pending=[];
const pulsesPerRev=20;
function step(){ const torque=0.02*duty-0.002*w; w+=torque/1e-4*STEP*1e-6; w=Math.max(w,0); angle+=w*STEP*1e-6; const n=Math.floor(angle/(2*Math.PI)*pulsesPerRev); while(lastEdge<n){ lastEdge++; pending.push(t); } t+=STEP; }
function advance(us){ debt+=us; while(debt>=STEP){ debt-=STEP; step(); deliver(); } }
let inIsr=false;
function deliver(){ if(inIsr) return; while(pending.length){ pending.shift(); for(const s of irqs){ inIsr=true; inst.exports.run_isr(s); inIsr=false; } } }
const CALL=4; // 每次 API 呼叫代表的 µs（之後用實機量）
const hw={ pin_mode(){advance(CALL)}, analog_write(p,v){ duty=v/255; advance(CALL) }, delay_us(us){ advance(us) }, micros(){ advance(CALL); return Math.floor(t+debt) }, attach(pin,mode,slot){ irqs.push(slot) }, print_ul(v){ log.push(v) }, halt(){ halted=true; throw new Error('halt') } };
const log=[];
inst=(await WebAssembly.instantiate(out['s.wasm'],{hw})).instance;
t0=performance.now();
inst.exports.arduino_setup();
try{ while(!halted) inst.exports.arduino_loop(); }catch(e){ if(!halted) throw e; }
const tr=performance.now()-t0;
console.log(JSON.stringify({compile_ms:Math.round(tc), wasm_bytes:out['s.wasm'].length, sim_s:t/1e6, wall_ms:Math.round(tr), printed:log.slice(0,8)}));
