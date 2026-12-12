import type { MainModule } from '@mujoco/mujoco';
import machinePy from '../programs/machine.py?raw';
import timePy from '../programs/simtime.py?raw';
import feetechPy from '../programs/feetech.py?raw';
import { Brownout, Sim, type PartStat, type Plan } from './sim.ts';

export interface MicroPython { registerJsModule(name: string, module: object): void; runPython(code: string): unknown; FS: { writeFile(path: string, data: string): void } }
export type LoadMicroPython = (o: { stdout: (s: string) => void; url?: string; linebuffer?: boolean; heapsize?: number }) => Promise<MicroPython>;

/** 用例外中斷 Python 的無限迴圈；執行後該 MicroPython 實例就丟棄 */
export class SimStop extends Error {}

/** 執行使用者程式，直到程式結束、出錯，或 sim.onStep 丟出 SimStop。回傳錯誤訊息或 null */
export async function runProgram(load: LoadMicroPython, sim: Sim, code: string, print: (s: string) => void, url?: string): Promise<string | null> {
  const mp = await load({ stdout: print, linebuffer: true, ...(url ? { url } : {}) });
  // 物理端丟出的錯誤會穿過 Python，先記下來才分得清楚
  let stop: unknown = null;
  const hw = Object.fromEntries(Object.entries(sim.hw).map(([k, f]) => [k, (...a: never[]) => {
    if (stop) throw stop;
    try { return (f as (...x: never[]) => unknown)(...a); } catch (e) { stop = e; throw e; }
  }]));
  mp.registerJsModule('_hw', hw);
  for (const [name, text] of [['machine', machinePy], ['simtime', timePy], ['feetech', feetechPy], ['main', code]]) mp.FS.writeFile(`/${name}.py`, text);
  mp.runPython("import sys\nsys.path.insert(0,'/')\nimport simtime\nsys.modules['time']=simtime\nsys.modules['utime']=simtime");
  let error: unknown = null;
  try { mp.runPython('import main'); } catch (e) { error = e; }
  const e = stop ?? error;
  if (e === null || e instanceof SimStop) return null;
  return e instanceof Brownout ? e.message : e instanceof Error ? e.message : String(e);
}

export interface TrialResult {
  seed: number; ok: boolean; error: string | null; failedAt: number | null; passed: boolean;
  maxTiltDeg: number; maxDrift: number; maxTurnDeg: number; topSpeed: number; peakCurrent: number; enduranceH: number | null; parts: PartStat[];
  /** 過熱保護動作或超溫（damage 為會損壞） */
  heat: { text: string; damage: boolean }[];
  /** 一直重複這次動作時，離溫度上限最近的零件還剩幾度；負的代表會超過 */
  heatMargin: number | null;
  /** 最後的輸出，方便看失敗原因 */
  log: string[];
}

/** 換掉 MicroPython 的執行方式（例如 Arduino C++ 的 runSketch）；介面同 runProgram */
export type Runner = (sim: Sim, print: (s: string) => void) => Promise<string | null>;

/** 全速跑一台。sampled 為 false 時用標稱值；有 runner 時用它跑程式，不用 MicroPython */
export async function runTrial(mj: MainModule, load: LoadMicroPython, p: Plan, seed: number, sampled = true, url?: string, runner?: Runner): Promise<TrialResult> {
  const sim = new Sim(mj, p, seed, sampled), t = p.doc.trial, log: string[] = [];
  let pushed = false, failedAt: number | null = null, error: string | null = null, passed = false;
  sim.onStep = () => {
    const now = sim.timeUs / 1e6;
    if (!pushed && now >= t.pushAt) { pushed = true; if (t.pushForce) sim.push(t.pushForce, t.pushDir, t.pushTime); }
    if (sim.failed) { failedAt = now; throw new SimStop(); }
    if (now >= t.seconds) throw new SimStop();
  };
  try {
    if (p.ready) {
      const print = (s: string) => { if (s.trim() === 'PASS') passed = true; log.push(s); if (log.length > 20) log.shift(); };
      error = await (runner ? runner(sim, print) : runProgram(load, sim, p.doc.program, print, url));
    }
    // 程式自己結束時，物理仍要跑完，機器人才有機會倒下
    if (!error && !sim.failed && sim.timeUs / 1e6 < t.seconds) try { sim.advance(t.seconds * 1e6); } catch (e) { if (!(e instanceof SimStop)) error = e instanceof Error ? e.message : String(e); }
    const hs = sim.heatStats(), heatMargin = hs.length ? Math.min(...hs.map((h) => h.limit - h.steady)) : null, heat = sim.notes.map((n) => ({ text: n.text, damage: n.damage }));
    const s = sim.stats, deg = 180 / Math.PI, parts = sim.partStats(), h = sim.endurance(), maxTurnDeg = s.maxTurn * deg;
    return {
      seed, error, failedAt, passed, log, parts, heat, heatMargin, ok: !error && failedAt === null && !heat.some((x) => x.damage) && (t.maxTurn <= 0 || maxTurnDeg < t.maxTurn) && (!t.needPass || passed),
      maxTiltDeg: s.maxTilt * deg, maxDrift: s.maxDrift, maxTurnDeg, topSpeed: s.topSpeed, peakCurrent: Math.max(0, ...parts.map((x) => x.peakCurrent)), enduranceH: Number.isFinite(h) ? h : null,
    };
  } finally { sim.dispose(); }
}

/** 二項比例的 Wilson 95% 信賴區間 */
export function wilson(ok: number, n: number): [number, number] {
  const z = 1.96, p = ok / n, d = 1 + (z * z) / n, c = p + (z * z) / (2 * n), h = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (c - h) / d), Math.min(1, (c + h) / d)];
}
