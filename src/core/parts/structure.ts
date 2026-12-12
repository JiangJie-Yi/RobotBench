/** 自製結構件、關節、輪子。尺寸與材料都由使用者決定 */
import { at, DEG, type Vec3 } from '../math.ts';
import { on } from '../param.ts';
import { box, capsule, cyl, decor, prism, sphere, type Poly, type Shape } from '../shapes.ts';
import { ends, faces, FACE, hinge, mm, type Field, type PartType } from '../types.ts';

const { b, c, d } = on('2026-12-11');
const fill: Field = { label: '填充率', unit: '%', value: 1, min: 0.05, max: 1 };
const base = { group: '結構', spec: {}, material: 'al' } as const;

/** 齒形外觀：齒頂、齒底各取一段，只用來看 */
const toothed = (n: number, r: number, m: number): Poly => Array.from({ length: n * 4 }, (_, i) => {
  const a = ((i + 0.5) / (n * 4)) * 2 * Math.PI, k = i % 4 < 2 ? r + 0.9 * m : r - 1.1 * m;
  return [Math.cos(a) * k, Math.sin(a) * k] as const;
});

const joint = { friction: d('摩擦扭力', 0.002, 'N·m', { tol: { rel: 0.5 } }), damping: d('阻尼', 0.0005, 'N·m·s/rad', { tol: { rel: 0.5 } }) };
const limits: Record<string, Field> = {
  limited: { label: '限制角度', unit: '', value: 0, min: 0, max: 1, options: [[0, '不限制'], [1, '限制']] },
  lo: { label: '最小角度', unit: '°', value: -90 * DEG, min: -180 * DEG, max: 0 }, hi: { label: '最大角度', unit: '°', value: 90 * DEG, min: 0, max: 180 * DEG },
};

export const STRUCTURE: Record<string, PartType> = {
  plate: {
    ...base, name: '板／方塊', desc: '任意長寬高的實心板或方塊。也可以固定在世界上當坡道、台階、障礙物。',
    design: { x: mm('長（前後）', 100, 1, 5000), y: mm('寬（左右）', 60, 1, 5000), z: mm('厚', 3, 0.5, 3000), fill },
    build: ({ d: p, look }) => ({ shapes: [box([p.x, p.y, p.z], look)], frames: faces([p.x, p.y, p.z]), mate: at(0, 0, -p.z / 2) }),
  },
  rod: {
    ...base, name: '圓棒／支柱', desc: '實心圓棒，軸向為 z。',
    design: { r: mm('半徑', 4, 0.5, 1000), h: mm('長', 100, 1, 5000), fill },
    build: ({ d: p, look }) => ({ shapes: [cyl(p.r, p.h, look)], frames: { ...ends(p.h), front: { label: '側面', ...at(p.r, 0, 0, FACE.front) } }, mate: at(0, 0, -p.h / 2) }),
  },
  tube: {
    ...base, name: '圓管', desc: '空心圓管。', limits: '物理碰撞把管子當實心；靜態干涉檢查會算中空。',
    design: { r: mm('外半徑', 10, 1, 1000), t: mm('管壁厚', 1, 0.2, 100), h: mm('長', 200, 1, 5000) },
    build: ({ d: p, look }) => ({ shapes: [cyl(p.r, p.h, look, [0, 0, 0], { ri: Math.max(0, p.r - p.t) })], frames: { ...ends(p.h), front: { label: '側面', ...at(p.r, 0, 0, FACE.front) } }, mate: at(0, 0, -p.h / 2) }),
  },
  boxTube: {
    ...base, name: '方管', desc: '矩形空心管，軸向為 z。',
    design: { x: mm('寬 x', 30, 2, 1000), y: mm('寬 y', 30, 2, 1000), t: mm('管壁厚', 2, 0.2, 100), h: mm('長', 300, 1, 5000) },
    build: ({ d: p, look }) => {
      const t = Math.min(p.t, p.x / 2 - 1e-5, p.y / 2 - 1e-5);
      return {
        shapes: [1, -1].flatMap((s) => [box([t, p.y, p.h], look, [s * (p.x - t) / 2, 0, 0]), box([p.x - 2 * t, t, p.h], look, [0, s * (p.y - t) / 2, 0])]),
        frames: faces([p.x, p.y, p.h]), mate: at(0, 0, -p.h / 2),
      };
    },
  },
  angle: {
    ...base, name: 'L 形角材', desc: '兩片互相垂直。水平片上面是 z=0，立面從前緣往下。',
    design: { x: mm('水平片長', 25, 3, 1000), z: mm('立面高', 30, 3, 1000), w: mm('寬', 25, 2, 5000), t: mm('厚', 2, 0.3, 50) },
    build: ({ d: p, look }) => ({
      shapes: [box([p.x, p.w, p.t], look, [0, 0, -p.t / 2]), box([p.t, p.w, p.z - p.t], look, [p.x / 2 - p.t / 2, 0, -p.t - (p.z - p.t) / 2])],
      frames: { top: { label: '水平片上面', ...at(0, 0, 0) }, under: { label: '水平片下面', ...at(0, 0, -p.t, FACE.bottom) }, front: { label: '立面外側', ...at(p.x / 2, 0, -p.z / 2, FACE.front) }, back: { label: '立面內側', ...at(p.x / 2 - p.t, 0, -p.z / 2 - p.t / 2, FACE.back) } },
      mate: at(0, 0, 0, FACE.bottom),
    }),
  },
  channel: {
    ...base, name: 'U 形支架', desc: '底片加兩側耳片，適合包住伺服馬達。底片下面是 z=0，耳片往上。',
    design: { x: mm('耳片寬', 20, 2, 1000), y: mm('內側寬', 40, 2, 2000), z: mm('耳片高', 30, 2, 1000), t: mm('厚', 2, 0.3, 50) },
    build: ({ d: p, look }) => ({
      shapes: [box([p.x, p.y + 2 * p.t, p.t], look, [0, 0, p.t / 2]), ...[1, -1].map((s) => box([p.x, p.t, p.z - p.t], look, [0, s * (p.y + p.t) / 2, p.t + (p.z - p.t) / 2]))],
      frames: { bottom: { label: '底片外側', ...at(0, 0, 0, FACE.bottom) }, top: { label: '底片內側', ...at(0, 0, p.t) }, left: { label: '左耳內側', ...at(0, p.y / 2, p.z - p.x / 2, FACE.right) }, right: { label: '右耳內側', ...at(0, -p.y / 2, p.z - p.x / 2, FACE.left) }, outL: { label: '左耳外側', ...at(0, p.y / 2 + p.t, p.z - p.x / 2, FACE.left) }, outR: { label: '右耳外側', ...at(0, -p.y / 2 - p.t, p.z - p.x / 2, FACE.right) } },
      mate: at(0, 0, 0),
    }),
  },
  poly: {
    ...base, name: '自由外形板', shape: 'poly', desc: '自己畫輪廓的平板，可以凹可以凸。',
    design: { h: mm('厚', 3, 0.5, 1000), fill },
    build: ({ d: p, poly, look }) => {
      const cx = poly.reduce((s, q) => s + q[0], 0) / poly.length, cy = poly.reduce((s, q) => s + q[1], 0) / poly.length;
      return { shapes: [prism(poly, p.h, look)], frames: { top: { label: '上面', ...at(cx, cy, p.h / 2) }, bottom: { label: '下面', ...at(cx, cy, -p.h / 2, FACE.bottom) } }, mate: at(cx, cy, -p.h / 2) };
    },
  },
  ball: {
    ...base, name: '球／膠囊', desc: '長度為 0 就是球。適合做腳尖、頭、緩衝。',
    design: { r: mm('半徑', 15, 1, 1000), h: mm('中段長', 0, 0, 3000), fill },
    build: ({ d: p, look }) => ({ shapes: [p.h > 1e-6 ? capsule(p.r, p.h, look) : sphere(p.r, look)], frames: ends(p.h + 2 * p.r), mate: at(0, 0, -p.h / 2 - p.r) }),
  },
  stl: {
    ...base, name: '匯入 STL', shape: 'mesh', material: 'pla', desc: '用其他 CAD 畫好的外形。', limits: '碰撞用凸包近似，凹洞會被填平；檔案必須是封閉曲面，重量才算得準。',
    design: { scale: { label: '單位換算', unit: '', value: 0.001, min: 0.000001, max: 10, options: [[0.001, '檔案單位 mm'], [0.01, '檔案單位 cm'], [0.0254, '檔案單位英寸'], [1, '檔案單位 m']] }, fill },
    build: ({ d: p, mesh, meshes, look }) => {
      const t = mesh ? meshes[mesh]?.tris : undefined;
      if (!t?.length) return { shapes: [box([0.02, 0.02, 0.02], look)], frames: faces([0.02, 0.02, 0.02]), mate: at(0, 0, -0.01) };
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < t.length; i++) { lo[i % 3] = Math.min(lo[i % 3], t[i]); hi[i % 3] = Math.max(hi[i % 3], t[i]); }
      const size = lo.map((v, i) => (hi[i] - v) * p.scale) as unknown as Vec3, mid = lo.map((v, i) => ((hi[i] + v) / 2) * p.scale) as unknown as Vec3;
      return { shapes: [{ kind: 'mesh', mesh: mesh!, scale: p.scale, pos: [0, 0, 0], rot: [1, 0, 0, 0], look, solid: true, visible: true, weight: 1, moving: false }], frames: faces(size, mid), mate: at(mid[0], mid[1], mid[2] - size[2] / 2) };
    },
  },

  // ── 沒有動力的關節
  bearing: {
    name: '軸承座（轉動關節）', group: '關節', material: 'al', desc: '沒有動力的轉軸。接在「轉軸」上的東西會跟著轉；可加角度限制與彈簧。',
    design: { r: mm('座外徑半徑', 11, 2, 500), h: mm('座長', 10, 1, 500), shaft: mm('軸半徑', 4, 0.5, 200), out: mm('軸伸出', 10, 0, 500), ...limits },
    spec: { ...joint, stiffness: d('彈簧', 0, 'N·m/rad'), rest: d('彈簧自然角度', 0, 'rad') },
    build: ({ d: p, s }) => ({
      shapes: [cyl(p.r, p.h, 'alu', [0, 0, -p.h / 2]), cyl(Math.min(p.shaft, p.r * 0.9), p.out + 0.001, 'steel', [0, 0, p.out / 2], { moving: true, weight: 2.9 })],
      frames: { shaft: { label: '轉軸', ...at(0, 0, p.out), moving: true, shaft: true }, bottom: { label: '座底', ...at(0, 0, -p.h, FACE.bottom) }, front: { label: '座側面', ...at(p.r, 0, -p.h / 2, FACE.front) } },
      mate: at(0, 0, -p.h),
      joint: hinge({ range: p.limited ? [p.lo, p.hi] : null, friction: s.friction, damping: s.damping, stiffness: s.stiffness, rest: s.rest }),
    }),
  },
  slider: {
    name: '滑軌／避震（直線關節）', group: '關節', material: 'al', desc: '沿 z 軸滑動。加上彈簧與阻尼就是避震器。',
    design: { r: mm('外管半徑', 12, 2, 500), h: mm('外管長', 80, 5, 3000), rod: mm('滑桿半徑', 6, 1, 300), out: mm('中間位置的伸出量', 40, 1, 3000), lo: mm('最多縮短', -20, -2000, 0), hi: mm('最多伸長', 20, 0, 2000) },
    spec: { friction: d('摩擦力', 1, 'N', { tol: { rel: 0.5 } }), damping: d('阻尼', 5, 'N·s/m', { tol: { rel: 0.3 } }), stiffness: d('彈簧', 0, 'N/m', { tol: { rel: 0.1 } }), rest: d('彈簧自然位置', 0, 'm', { note: '比 0 大代表預壓，把滑桿往外推' }) },
    build: ({ d: p, s }) => ({
      shapes: [cyl(p.r, p.h, 'alu', [0, 0, -p.h / 2]), cyl(Math.min(p.rod, p.r * 0.95), p.out, 'steel', [0, 0, p.out / 2], { moving: true, weight: 2.9 })],
      frames: { rod: { label: '滑桿端', ...at(0, 0, p.out), moving: true }, bottom: { label: '外管底', ...at(0, 0, -p.h, FACE.bottom) }, front: { label: '外管側面', ...at(p.r, 0, -p.h / 2, FACE.front) } },
      mate: at(0, 0, -p.h),
      joint: hinge({ type: 'slide', range: [p.lo, p.hi], friction: s.friction, damping: s.damping, stiffness: s.stiffness, rest: s.rest }),
    }),
  },
  ballJoint: {
    name: '球接頭', group: '關節', material: 'steel', desc: '三個方向都能轉，沒有動力。適合連桿端、拉桿。',
    design: { r: mm('球半徑', 5, 1, 200), h: mm('座長', 10, 1, 500), cone: { label: '最大偏角', unit: '°', value: 30 * DEG, min: 1 * DEG, max: 180 * DEG } },
    spec: { friction: d('摩擦扭力', 0.001, 'N·m', { tol: { rel: 0.5 } }), damping: d('阻尼', 0.0005, 'N·m·s/rad') },
    build: ({ d: p, s }) => ({
      shapes: [cyl(p.r * 1.3, p.h, 'steel', [0, 0, -p.h / 2 - p.r * 0.4]), sphere(p.r, 'brass', [0, 0, 0], { moving: true })],
      frames: { stud: { label: '球頭', ...at(0, 0, p.r), moving: true, shaft: true }, bottom: { label: '座底', ...at(0, 0, -p.h - p.r * 0.4, FACE.bottom) } },
      mate: at(0, 0, -p.h - p.r * 0.4),
      joint: hinge({ type: 'ball', range: [0, p.cone], friction: s.friction, damping: s.damping }),
    }),
  },

  // ── 齒輪、皮帶輪
  gear: {
    name: '正齒輪', group: '引擎與傳動', material: 'steel', desc: '裝在轉軸上，再用「齒輪嚙合」把兩顆連起來。節圓半徑＝模數×齒數÷2。', limits: '不算背隙與齒面強度。',
    design: { teeth: { label: '齒數', unit: '', value: 20, min: 6, max: 400, int: true }, module: mm('模數', 1, 0.2, 20), w: mm('齒寬', 8, 1, 300) },
    spec: { efficiency: d('嚙合效率', 0.97, '', { tol: { range: [0.94, 0.99] } }) },
    build: ({ d: p, look }) => {
      const r = (p.module * p.teeth) / 2;
      return { shapes: [cyl(r, p.w, look, [0, 0, 0], { visible: false }), decor(prism(toothed(p.teeth, r, p.module), p.w, look))], frames: ends(p.w), mate: at(0, 0, p.w * 0.3) };
    },
  },
  pulley: {
    name: '皮帶輪／鏈輪', group: '引擎與傳動', material: 'al', desc: '用「皮帶或鏈條」連兩顆，同方向轉。節圓半徑＝節距×齒數÷2π。', limits: '不算皮帶彈性、張力與打滑；皮帶本身的重量不計。',
    design: { teeth: { label: '齒數', unit: '', value: 20, min: 8, max: 400, int: true }, pitch: mm('節距', 5, 1, 60), w: mm('寬', 10, 1, 300) },
    spec: { efficiency: d('傳動效率', 0.95, '', { tol: { range: [0.9, 0.98] } }) },
    build: ({ d: p, look }) => {
      const r = (p.pitch * p.teeth) / (2 * Math.PI);
      return { shapes: [cyl(r, p.w, look), ...[1, -1].map((k) => decor(cyl(r + p.pitch * 0.2, p.w * 0.08, 'black', [0, 0, k * p.w * 0.5])))], frames: ends(p.w), mate: at(0, 0, p.w * 0.3) };
    },
  },

  // ── 輪子
  wheel80: {
    name: '80×10 mm 輪', group: '輪子', model: 'Pololu 3690', desc: '塑膠輪框加橡膠胎，套在 4 mm 軸上。', limits: '不算輪胎變形與滾動阻力。',
    design: {},
    spec: {
      radius: b('輪半徑', 0.04, 'm', 'https://www.pololu.com/product/3690/specs', { tol: { rel: 0.01 } }), width: b('輪寬', 0.01, 'm', 'https://www.pololu.com/product/3690/specs'),
      mass: b('重量', 0.023, 'kg', 'https://www.pololu.com/product/3690/specs', { tol: { rel: 0.05 } }),
      friction: d('輪胎與地面摩擦係數', 0.8, '', { tol: { range: [0.5, 1.1] }, critical: true }),
    },
    price: { currency: 'USD', tiers: [[1, 11.95], [5, 10.99], [25, 10.11]], pack: 2, source: 'https://www.pololu.com/product/3690', date: '2026-12-10' },
    build: ({ s }) => ({ shapes: wheelLook(s.radius, s.width, 0.35), frames: ends(s.width), mate: at(0, 0, 0.003) }),
  },
  tyre: {
    name: '汽車輪胎 205/45R17', group: '輪子', desc: '含鋁圈。尺寸由胎規換算。', limits: '不算胎壓、側偏特性與升溫；側滑只用固定摩擦係數。',
    design: {},
    spec: {
      radius: c('輪半徑', (17 * 25.4) / 2000 + 0.205 * 0.45, 'm', '由胎規 205/45R17 換算，未扣承重下沉'), width: c('胎寬', 0.205, 'm', '胎規'),
      mass: d('輪胎加輪圈重量', 18, 'kg', { tol: { rel: 0.2 } }),
      friction: c('輪胎與路面摩擦係數', 0.8, '', '乾柏油橡膠 0.5–0.9（https://www.engineeringtoolbox.com/friction-coefficients-d_778.html）取中上值', { tol: { range: [0.5, 0.9] }, critical: true }),
      rolling: c('滾動阻力係數', 0.01, '', '新胎平均約 0.01，範圍 0.007–0.014（https://books.nap.edu/read/11620/chapter/5）', { tol: { range: [0.007, 0.014] } }),
    },
    price: null,
    build: ({ s }) => ({ shapes: wheelLook(s.radius, s.width, 0.7), frames: ends(s.width), mate: at(0, 0, -s.width * 0.1) }),
  },
  wheel: {
    name: '自訂輪子', group: '輪子', material: 'abs', desc: '自己決定半徑、寬度和重量。',
    design: { r: mm('半徑', 50, 3, 2000), w: mm('寬', 20, 1, 1000), fill: { ...fill, value: 0.4 } },
    spec: { friction: d('輪子與地面摩擦係數', 0.8, '', { tol: { range: [0.5, 1.1] }, critical: true }), rolling: d('滾動阻力係數', 0.015, '', { tol: { range: [0.005, 0.03] } }) },
    build: ({ d: p }) => ({ shapes: wheelLook(p.r, p.w, 0.5), frames: ends(p.w), mate: at(0, 0, p.w * 0.3) }),
  },
  caster: {
    name: '萬向滾珠輪', group: '輪子', material: 'steel', desc: '球可以往任何方向滾，當第三個支撐點。',
    design: { r: mm('球半徑', 8, 2, 200), h: mm('總高', 22, 5, 500) },
    spec: { friction: d('球與地面摩擦係數', 0.3, '', { tol: { range: [0.15, 0.5] } }), roll: d('球座摩擦扭力', 0.0005, 'N·m', { tol: { rel: 0.5 } }) },
    build: ({ d: p, s }) => {
      const top = Math.max(p.h - p.r, p.r * 1.1);
      return {
        shapes: [cyl(p.r * 1.35, top - p.r * 0.3, 'black', [0, 0, p.r * 0.3 + (top - p.r * 0.3) / 2], { weight: 0.2 }), sphere(p.r, 'steel', [0, 0, 0], { moving: true })],
        frames: { top: { label: '鎖附面', ...at(0, 0, top) } }, mate: at(0, 0, top, FACE.bottom),
        joint: hinge({ type: 'ball', friction: s.roll }),
      };
    },
  },
};

function wheelLook(r: number, w: number, rim: number): Shape[] {
  const ri = r * (1 - 0.28 * (1 - rim * 0.3)), hub = Math.min(r * 0.2, 0.06);
  // 碰撞與重量用完整圓柱；看得到的是胎、輪圈和一根橘色輪輻
  return [
    cyl(r, w, 'black', [0, 0, 0], { visible: false }),
    decor(cyl(r, w, 'black', [0, 0, 0], { ri })), decor(cyl(hub, w * 0.9, 'white')),
    ...Array.from({ length: 5 }, (_, i) => { const a = (i * 2 * Math.PI) / 5, l = ri - hub * 0.6, m = hub * 0.6 + l / 2; return decor(box([l, r * 0.13, w * 0.5], i ? 'white' : 'orange', [Math.cos(a) * m, Math.sin(a) * m, 0], { rot: [Math.cos(a / 2), 0, 0, Math.sin(a / 2)] })); }),
  ];
}
