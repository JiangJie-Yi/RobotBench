// 套件不裝進專案：在專案外的資料夾 npm i 後，用環境變數 POC_MODULES 指向那裡的 node_modules。
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
const mod = async (n) => createRequire(`${process.env.POC_MODULES}/_.js`)(n);
const { Simulator, USBCDC, ConsoleLogger, LogLevel } = await mod("rp2040js");
const { bootromB1 } = await import(pathToFileURL(process.argv[3]).href);
import { readFileSync } from 'fs';
const sim=new Simulator(), mcu=sim.rp2040; mcu.loadBootrom(bootromB1); mcu.logger=new ConsoleLogger(LogLevel.Error);
const uf2=readFileSync(process.argv[2]);
for(let o=0;o+512<=uf2.length;o+=512){ const v=new DataView(uf2.buffer,uf2.byteOffset+o,512); const addr=v.getUint32(12,true), n=v.getUint32(16,true); mcu.flash.set(uf2.subarray(o+32,o+32+n), addr-0x10000000); }
const cdc=new USBCDC(mcu.usbCtrl); let outText='', connected=false;
cdc.onDeviceConnected=()=>{ connected=true; };
cdc.onSerialData=(b)=>{ outText+=Buffer.from(b).toString('latin1'); };
const send=(s)=>{ for(const c of Buffer.from(s,'latin1')) cdc.sendSerialByte(c); };
// 量 GP15 的 PWM：用模擬時鐘（ns）記錄邊緣
let rise=null, hiNs=0, periods=0, lastRise=null; const clk=sim.clock;
mcu.gpio[15].addListener((state)=>{ const hi=state===1||state===true||String(state).includes('High'); const t=clk.nanos; if(hi){ if(lastRise!==null) periods++; lastRise=t; rise=t;} else if(rise!==null){ if(periods>0) hiNs+=t-rise; rise=null; } });
mcu.core.PC=0x10000000;
// 自己的步進迴圈：每次跑 100 µs 的模擬時間，之後才是物理的一步
const cycleNs=8, STEP_NS=100_000; let physSteps=0;
function runFor(ns){ const end=clk.nanos+ns; while(clk.nanos<end){ if(mcu.core.waiting){ const d=Math.min(clk.nanosToNextAlarm, end-clk.nanos); clk.tick(Math.max(d,1)); } else clk.tick(mcu.core.executeInstruction()*cycleNs); } }
function runUntil(pred, maxSimNs){ const t0=clk.nanos; while(!pred() && clk.nanos-t0<maxSimNs){ runFor(STEP_NS); physSteps++; } }
let w0=performance.now();
runUntil(()=>connected, 5e9); send('\r\n'); runUntil(()=>outText.includes('>>> '), 5e9);
const boot={sim_ms:clk.nanos/1e6, wall_ms:Math.round(performance.now()-w0)};
const code=["from machine import Pin, PWM","import time","p=PWM(Pin(15)); p.freq(1000); p.duty_u16(16384)","t=time.ticks_us()","x=0","for i in range(2000): x+=i*i","print('busy_us', time.ticks_diff(time.ticks_us(),t))","t=time.ticks_us(); time.sleep_ms(200); print('sleep_us', time.ticks_diff(time.ticks_us(),t))","print('DONE')"].join('\n');
outText=''; send('\x05'); runFor(2e6); send(code.replace(/\n/g,'\r')); send('\x04');
const s0=clk.nanos; w0=performance.now(); hiNs=0; periods=0; lastRise=null;
runUntil(()=>outText.includes('DONE\r\n'), 10e9);
const run={sim_ms:(clk.nanos-s0)/1e6, wall_ms:Math.round(performance.now()-w0)};
console.log(JSON.stringify({boot, run, speed_vs_real:(run.sim_ms/run.wall_ms).toFixed(2)+'x', pwm_periods:periods, pwm_duty:periods?(hiNs/periods/1e6).toFixed(4):null, expected_duty:(16384/65536).toFixed(4), output:outText.split('\r\n').filter(l=>/busy_us|sleep_us/.test(l))}));
