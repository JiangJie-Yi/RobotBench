// 公差模擬：npm run mc；DOC=car|vehicle|arm|humanoid RUNS=100 PUSH=6
import { test } from 'vitest';
import loadMujoco from '@mujoco/mujoco';
import { loadMicroPython } from '@micropython/micropython-webassembly-pyscript/micropython.mjs';
import { percentile, sensitivity } from '../src/core/analysis.ts';
import { plan } from '../src/core/sim.ts';
import { runTrial, wilson, type TrialResult } from '../src/core/run.ts';
import { EXAMPLES } from '../src/examples/index.ts';

test('公差模擬', async () => {
  const E = process.env, n = Number(E.RUNS ?? 100), mj = await loadMujoco(), doc = EXAMPLES.find((e) => e.id === (E.DOC ?? 'car'))!.make();
  if (E.PUSH) doc.trial.pushForce = Number(E.PUSH);
  const p = plan(mj, doc), rs: TrialResult[] = [];
  for (let s = 1; s <= n; s++) rs.push(await runTrial(mj, loadMicroPython, p, s));
  const ok = rs.filter((r) => r.ok), [lo, hi] = wilson(ok.length, n), q = (f: (r: TrialResult) => number) => [0.05, 0.5, 0.95].map((x) => percentile(ok.map(f), x)?.toFixed(2)).join(' / ');
  console.log(`${doc.name}，推 ${doc.trial.pushForce} N：${ok.length}/${n} 過關（95% 區間 ${(lo * 100).toFixed(1)}–${(hi * 100).toFixed(1)}%）`);
  console.log(`5% / 中間 / 95%：傾斜 ${q((r) => r.maxTiltDeg)}°，離開起點 ${q((r) => r.maxDrift)} m，峰值電流 ${q((r) => r.peakCurrent)} A，連續運轉離溫度上限 ${q((r) => r.heatMargin ?? 0)} °C`);
  for (const r of rs.filter((x) => !x.ok).slice(0, 10)) console.log(`第 ${r.seed} 台：`, r.error ?? r.heat.find((h) => h.damage)?.text ?? (r.failedAt !== null ? `${r.failedAt.toFixed(1)} 秒傾斜超過上限` : `偏轉 ${r.maxTurnDeg.toFixed(0)}°，PASS ${r.passed}`));
  console.log(sensitivity(doc, rs).items.slice(0, 6).map((i) => `${i.part}・${i.param.label} ${i.corr.toFixed(2)}`).join('\n'));
}, 3e6);
