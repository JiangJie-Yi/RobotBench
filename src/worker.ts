import loadMujoco from '@mujoco/mujoco';
import mujocoWasm from '@mujoco/mujoco/mujoco.wasm?url';
import { loadMicroPython } from '@micropython/micropython-webassembly-pyscript/micropython.mjs';
import pyWasm from '@micropython/micropython-webassembly-pyscript/micropython.wasm?url';
import { interference, type Clash } from './core/checks.ts';
import { compile } from './core/compile.ts';
import { resolveAll, type Doc } from './core/doc.ts';
import { routeAll, type Route } from './core/routes.ts';
import { runProgram, runTrial, type Runner, type TrialResult } from './core/run.ts';
import { runSketch } from './arduino/runtime.ts';
import { plan, Sim, type Channel, type HeatStat, type PartStat } from './core/sim.ts';

export type ToWorker =
  /** control: [推的次數, 推力 0.01 N, 方向（度；1000 往上、-1000 往下）, 推哪個剛體（compiled.bodies 的序號 + 1；0 是整台）] */
  /** wasm：Arduino C++ 編好的程式（doc.lang 為 'cpp' 時）；沒有就跑 doc.program 的 MicroPython */
  | { type: 'live'; doc: Doc; control: SharedArrayBuffer; wasm?: Uint8Array }
  | { type: 'batch'; doc: Doc; seeds: number[]; wasm?: Uint8Array }
  | { type: 'check'; doc: Doc; n: number };
export type FromWorker =
  | { type: 'ready'; names: string[]; main: string | null; channels: Channel[] }
  | { type: 'frame'; t: number; bodies: Float32Array; values: number[]; failed: boolean }
  | { type: 'print'; text: string }
  /** 程式結束；物理還在跑 */
  | { type: 'done' }
  | { type: 'end'; error: string | null; stats: PartStat[]; heat: HeatStat[] }
  /** 過熱保護或超溫 */
  | { type: 'warn'; text: string }
  | { type: 'trial'; result: TrialResult }
  | { type: 'checked'; n: number; clashes: Clash[]; routes: (Route | null)[]; error: string | null }
  | { type: 'crash'; message: string };

const send = (m: FromWorker) => postMessage(m);
const FRAME_US = 1e6 / 60;
let engine: ReturnType<typeof loadMujoco> | null = null;
const mujoco = () => (engine ??= loadMujoco({ locateFile: () => mujocoWasm }));

async function live(doc: Doc, shared: SharedArrayBuffer, wasm?: Uint8Array) {
  const mj = await mujoco(), p = plan(mj, doc), sim = new Sim(mj, p), control = new Int32Array(shared), sleeper = new Int32Array(new SharedArrayBuffer(4));
  const main = sim.compiled.bodies.find((_, i) => sim.bodyIds[i] === sim.main)?.name ?? null;
  send({ type: 'ready', names: sim.compiled.bodies.map((b) => b.name), main, channels: sim.channels });
  sim.onNote = (text) => send({ type: 'warn', text });
  let pushes = Atomics.load(control, 0), next = 0, wall = performance.now();
  sim.onStep = () => {
    const n = Atomics.load(control, 0);
    if (n !== pushes) { pushes = n; const dir = Atomics.load(control, 2), k = Atomics.load(control, 3); sim.push(Atomics.load(control, 1) / 100, dir, 0.1, k > 0 ? sim.bodyIds[k - 1] ?? null : null, dir === 1000 ? 1 : dir === -1000 ? -1 : 0); }
    if (sim.timeUs < next) return;
    next += FRAME_US;
    send({ type: 'frame', t: sim.timeUs / 1e6, bodies: sim.bodies(), values: sim.read(), failed: sim.failed });
    // 對齊真實時間；落後太多就不追趕
    wall += FRAME_US / 1000;
    const ahead = wall - performance.now();
    if (ahead > 1) Atomics.wait(sleeper, 0, 0, ahead); else if (ahead < -200) wall = performance.now();
  };
  const print = (text: string) => send({ type: 'print', text });
  const error = !p.ready ? null : wasm ? await runSketch(sim, wasm, print) : await runProgram(loadMicroPython, sim, doc.program, print, pyWasm);
  if (!error) { send({ type: 'done' }); sim.advance(20e6); }
  send({ type: 'end', error, stats: sim.partStats(), heat: sim.heatStats() });
}
async function batch(doc: Doc, seeds: number[], wasm?: Uint8Array) {
  const mj = await mujoco(), p = plan(mj, doc), mod = wasm ? await WebAssembly.compile(wasm as BufferSource) : null;
  const runner: Runner | undefined = mod ? (sim, print) => runSketch(sim, mod, print) : undefined;
  for (const seed of seeds) send({ type: 'trial', result: await runTrial(mj, loadMicroPython, p, seed, true, pyWasm, runner) });
  send({ type: 'end', error: null, stats: [], heat: [] });
}
async function check(doc: Doc, n: number) {
  const mj = await mujoco(), R = resolveAll(doc);
  let clashes: Clash[] = [], error: string | null = null;
  try { clashes = interference(mj, doc); } catch (e) { error = e instanceof Error ? e.message : String(e); }
  send({ type: 'checked', n, clashes, error, routes: routeAll(doc, R, compile(doc, R)) });
}
onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  (m.type === 'live' ? live(m.doc, m.control, m.wasm) : m.type === 'batch' ? batch(m.doc, m.seeds, m.wasm) : check(m.doc, m.n)).catch((err) => send({ type: 'crash', message: err instanceof Error ? err.message : String(err) }));
};
