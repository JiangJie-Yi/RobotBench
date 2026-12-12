// 套件不裝進專案：在專案外的資料夾 npm i 後，用環境變數 POC_MODULES 指向那裡的 node_modules。
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
const mod = async (n) => createRequire(`${process.env.POC_MODULES}/_.js`)(n);
const { CPU, avrInstruction, AVRTimer, timer0Config, AVRIOPort, portBConfig, portDConfig } = await mod("avr8js");
const ldi=(d,k)=>0xE000|((k&0xF0)<<4)|((d-16)<<4)|(k&0x0F);
const out=(a,r)=>0xB800|((a&0x30)<<5)|(r<<4)|(a&0x0F);
const prog=[ldi(16,0x40),out(0x0A,16), ldi(16,0x83),out(0x24,16), ldi(16,64),out(0x27,16), ldi(16,0x01),out(0x25,16), ldi(16,0x20),out(0x04,16), out(0x03,16), 0xCFFE];
const flash=new Uint16Array(0x4000); flash.set(prog);
const cpu=new CPU(flash); new AVRTimer(cpu,timer0Config); const pd=new AVRIOPort(cpu,portDConfig), pb=new AVRIOPort(cpu,portBConfig);
let hi=0, lastRise=null, lastFall=null, highCycles=0, periods=0, pbToggles=0;
pd.addListener((v,o)=>{ const now=(v>>6)&1, was=(o>>6)&1; if(now&&!was){ if(lastRise!==null) periods++; lastRise=cpu.cycles; } if(!now&&was&&lastRise!==null){ highCycles+=cpu.cycles-lastRise; } });
pb.addListener(()=>pbToggles++);
const F=16e6, STEP_US=100, CYC=F*STEP_US/1e6; // 物理每 100 µs 一步，CPU 就跑 1600 個時脈
const t0=performance.now(); let steps=0;
while(cpu.cycles<F*1){ const end=cpu.cycles+CYC; while(cpu.cycles<end){ avrInstruction(cpu); cpu.tick(); } steps++; /* 這裡呼叫 physics.step() */ }
const ms=performance.now()-t0;
console.log(JSON.stringify({sim_s:cpu.cycles/F, wall_ms:Math.round(ms), speed_vs_real:(1000/ms).toFixed(2)+'x', physics_steps:steps, pwm_periods:periods, pwm_duty:(highCycles/(periods*256)).toFixed(4), expected_duty:(65/256).toFixed(4), pb5_toggles:pbToggles}));
