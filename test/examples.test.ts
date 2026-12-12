import { describe, expect, test } from 'vitest';
import loadMujoco from '@mujoco/mujoco';
import { loadMicroPython } from '@micropython/micropython-webassembly-pyscript/micropython.mjs';
import { designChecks, interference } from '../src/core/checks.ts';
import { analyze } from '../src/core/circuit.ts';
import { compile } from '../src/core/compile.ts';
import { massOf, placeAll, resolveAll } from '../src/core/doc.ts';
import { apply, inv, mul, type Vec3 } from '../src/core/math.ts';
import { routeAll } from '../src/core/routes.ts';
import { runTrial } from '../src/core/run.ts';
import { plan } from '../src/core/sim.ts';
import { carDoc } from '../src/examples/car.ts';
import { EXAMPLES } from '../src/examples/index.ts';

const mj = await loadMujoco();
describe.each(EXAMPLES.map((e) => [e.name, e] as const))('範例 %s', (_n, e) => {
  const doc = e.make(), R = resolveAll(doc), P = placeAll(doc, R), a = analyze(doc, R), c = compile(doc, R);
  test('零件不重疊、接線沒問題、設計檢查沒有錯誤', () => {
    expect(interference(mj, doc)).toEqual([]); expect(a.issues).toEqual([]);
    expect(designChecks(doc, R, P, a).filter((f) => f.level === 'bad')).toEqual([]);
  });
  test('3D 走線都走得到，也不穿過零件', () => {
    const bad = new Set<string>();
    routeAll(doc, R, c).forEach((r, i) => {
      if (!r || r.a.body !== r.b.body) return; // 跨關節的線是有餘長的示意曲線
      if (!r.points) { bad.add(`${doc.wires[i].join('→')} 走不到`); return; }
      const first = r.points[0], last = r.points.at(-1)!, far = (p: Vec3, q: Vec3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]), own = doc.wires[i].map((t) => t.split('.')[0]);
      for (let k = 1; k < r.points.length; k++) for (let n = 0; n <= 10; n++) {
        const p = r.points[k - 1].map((v, j) => v + ((r.points![k][j] - v) * n) / 10) as unknown as Vec3;
        for (const [id, w] of c.where) if (w.body === r.a.body) for (const s of R.get(id)!.shapes) {
          if (!s.solid || (s.moving && w.out) || (own.includes(id) && Math.min(far(p, first), far(p, last)) < 0.012)) continue;
          const v = apply(inv(mul(w.pose, s)), p), e = 0.0002;
          if (s.kind === 'box' ? v.every((x, j) => Math.abs(x) < s.size[j] / 2 - e) : s.kind === 'cyl' && Math.abs(v[2]) < s.h / 2 - e && Math.hypot(v[0], v[1]) < s.r - e) bad.add(`${doc.wires[i].join('→')} × ${id}`);
        }
      }
    });
    expect([...bad]).toEqual([]);
  });
  test('物理模型的總重等於零件加總', () => {
    const m = mj.MjModel.from_xml_string(c.xml)!, sum = [...m.body_mass].reduce((x: number, y: number) => x + y, 0), fixed = doc.parts.filter((p) => p.fixed).length;
    if (!fixed) expect(Math.abs(sum / massOf(doc, R, P, R.keys()).mass - 1)).toBeLessThan(1e-5);
    m.delete();
  });
  test('標稱值跑完測試合格', async () => { const r = await runTrial(mj, loadMicroPython, plan(mj, doc), 1, false); expect([r.error, r.failedAt, r.ok]).toEqual([null, null, true]); }, 120000);
});
describe('平衡車對照舊模型', () => {
  test('總重與舊模型相同', () => { const d = carDoc(), R = resolveAll(d); expect(massOf(d, R, placeAll(d, R), R.keys()).mass).toBeCloseTo(0.632488, 5); });
  test('不控制就會倒', async () => expect((await runTrial(mj, loadMicroPython, plan(mj, { ...carDoc(), program: '' }), 1, false)).failedAt).not.toBeNull());
  test('同一個種子結果完全相同', async () => { const p = plan(mj, carDoc()), r = [await runTrial(mj, loadMicroPython, p, 7), await runTrial(mj, loadMicroPython, p, 7), await runTrial(mj, loadMicroPython, p, 8)]; expect(r[1]).toEqual(r[0]); expect(r[2].maxDrift).not.toBe(r[0].maxDrift); }, 60000);
});
