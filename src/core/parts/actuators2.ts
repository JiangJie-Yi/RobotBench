/**
 * 致動器擴充型錄：步進馬達與驅動器、無刷馬達與電調、氣壓缸與電磁閥、液壓缸與泵、線繩、彈簧。
 * 數值查詢日期 2026-12-12。B = 原廠規格書或產品頁；C = 由 B 級數值或公式推算（寫出算法）；D = 假設。
 *
 * 模擬還沒有這些零件的行為（現有 device 種類不適用），所以都不設 device：
 * 馬達、缸在模擬裡是「沒有動力的關節」，彈簧是帶剛性的被動關節。
 * 物理模型在 src/core/models/*.ts；鍵名（spec 的 key）對應各模型的 *FromSpec()。接法見 notes/handoff/actuators.md。
 */
import { at } from '../math.ts';
import { on, type Param } from '../param.ts';
import { box, cyl, decor, type Shape } from '../shapes.ts';
import { FACE, hinge, mm, type Frames, type PartType, type Pin, type PinRole } from '../types.ts';
import { windings } from '../thermal.ts';

const { b, c, d } = on('2026-12-12');
const RPM = Math.PI / 30, LB = 4.4482216, INCH = 0.0254, PSI = 6894.757;
const NOT_SIMULATED = '模擬裡還沒有這種致動器的行為：目前只是一個沒有動力的關節，物理模型（src/core/models）已寫好、等主程式接上。';

// ── 共用：電路板（驅動器、電調）
/** 板邊一排焊點（上面、朝上），由 −y 往 +y 排；u 是沿 x 的位置（m） */
function padRow(list: [string, PinRole, string?][], u: number, y: number, z: number): Pin[] {
  const step = Math.min(0.00254, (y * 0.9) / Math.max(1, list.length - 1));
  return list.map(([name, role, label], i) => ({ ...role, name, ...(label ? { label } : {}), pos: [u, (i - (list.length - 1) / 2) * step, z], dir: [0, 0, 1], hole: 0.001 }) as Pin);
}
function board(x: number, y: number, z: number, look = 'pcb', pins: Pin[] = []): { shapes: Shape[]; frames: Frames; mate: ReturnType<typeof at>; pins: Pin[] } {
  return {
    pins,
    shapes: [box([x, y, z], look, [0, 0, z / 2])],
    frames: { top: { label: '上面', ...at(0, 0, z) }, bottom: { label: '下面', ...at(0, 0, 0, FACE.bottom) } },
    mate: at(0, 0, 0),
  };
}
/** 電路板的熱：由規格書過熱保護溫度與我方設定的連續電流反推熱阻 */
function boardHeat(o: { power: number; how: string; shut: number; shutSrc: string; shutNote?: string; tau?: number }): Record<string, Param> {
  return {
    rth: c('熱阻：晶片到空氣', (o.shut - 25) / o.power, 'K/W', `25 °C 環境、${o.how} 時剛好到過熱保護：(${o.shut} − 25) ÷ ${o.power.toFixed(2)} W`, { tol: { rel: 0.4 }, critical: true, note: '沒有散熱片、平放在靜止空氣中；銅箔與風量會差很多' }),
    tau: d('升溫時間常數', o.tau ?? 30, 's', { tol: { rel: 0.5 } }),
    tshut: b('過熱保護溫度', o.shut, '°C', o.shutSrc, { note: o.shutNote }),
  };
}

// ── 步進馬達（NEMA 17，Pololu 經銷的 SOYO 馬達）
interface Nema { wires?: string; id: string; model: string; length: number; amps: number; volts: number; ohm: number; mh: number; holdNcm: number; detent: Param; inertia: Param; mass: Param; page: string; ds: string; note: string }
function nema17(o: Nema): PartType {
  const P = 2 * o.amps ** 2 * o.ohm, rth = 80 / P;
  return {
    name: `NEMA 17 步進馬達 ${o.amps} A`, group: '馬達', model: o.model,
    desc: `42 mm 方形、機身長 ${o.length * 1000} mm，每轉 200 步，保持轉矩 ${o.holdNcm} N·cm。要配步進驅動器。`,
    device: 'stepper',
    limits: `${o.note}${o.wires ?? '四條線 1A、1B（A 相）、2A、2B（B 相）接步進驅動器的同名輸出。'}拉出轉矩曲線由模型算（R、L、保持轉矩、供電），不是查表；不算鐵損（用黏滯阻尼近似）與共振區細節。`,
    design: {}, price: null,
    spec: {
      steps: b('每轉全步數', 200, 'step/rev', o.page, { note: '步距角 1.8°' }),
      rated: b('額定相電流', o.amps, 'A', o.ds, { critical: true }), ratedVolts: b('額定電壓', o.volts, 'V', o.ds, { note: '定電壓驅動時的值；用斬波驅動器時供電可以高很多' }),
      resistance: b('相電阻（25 °C）', o.ohm, 'Ω', o.ds, { tol: { rel: 0.1 }, critical: true, note: '規格書 ±10%' }),
      inductance: b('相電感', o.mh / 1000, 'H', o.ds, { tol: { rel: 0.2 }, critical: true, note: '規格書 ±20%；決定高速時的扭矩' }),
      holding: b('保持轉矩（兩相額定電流）', o.holdNcm / 100, 'N·m', o.ds, { critical: true, note: '規格書沒有寫公差與量測方法；用細分驅動時，單相位置的保持轉矩是這個值 ÷ √2' }),
      detent: o.detent, rotorInertia: o.inertia,
      viscous: d('黏滯阻尼（鐵損與軸承）', 2e-4, 'N·m·s/rad', { tol: { range: [5e-5, 1e-3] }, note: '決定共振與高速扭矩下降的一部分；需要實測' }),
      mass: o.mass,
      rth: c('總熱阻：繞組到空氣', rth, 'K/W', `規格書溫升上限 80 K ÷ 兩相額定銅損 2 × ${o.amps}² × ${o.ohm} = ${P.toFixed(2)} W，${o.ds}`, { note: '規格書寫「80 max」，所以這是熱阻的上限' }),
      rwh: d('熱阻：繞組到外殼', rth * 0.25, 'K/W', { tol: { rel: 0.4 }, critical: true, note: '總熱阻 25% 的分配比例是假設' }),
      rha: d('熱阻：外殼到空氣', rth * 0.75, 'K/W', { tol: { rel: 0.3 }, critical: true, note: '總熱阻 75%；靜止空氣、沒有散熱片' }),
      tauW: d('繞組升溫時間常數', 30, 's', { tol: { rel: 0.5 } }), tauH: d('外殼升溫時間常數', 900, 's', { tol: { rel: 0.5 }, note: '約 0.3 kg 鋼鋁 × 比熱 × 外殼熱阻的量級' }),
      tmax: c('繞組溫度上限', 130, '°C', `規格書標 B 級絕緣（${o.ds}），IEC 60085 的 B 級為 130 °C`),
    },
    build: ({ s }) => {
      const L = o.length, F = 0.0423;
      return {
        shapes: [box([F, F, L], 'black', [0, 0, -L / 2]), decor(box([F * 0.98, F * 0.98, 0.008], 'silver', [0, 0, -0.004])), decor(box([F * 0.98, F * 0.98, 0.008], 'silver', [0, 0, -L + 0.004])), decor(cyl(0.011, 0.002, 'silver', [0, 0, 0.001])), { ...cyl(0.0025, 0.024, 'silver', [0, 0, 0.012], { moving: true }), weight: 0 }],
        frames: { shaft: { label: '輸出軸', ...at(0, 0, 0.024), moving: true, shaft: true }, face: { label: '安裝面', ...at(0, 0, 0) }, back: { label: '尾端', ...at(0, 0, -L, FACE.bottom) }, side: { label: '側面', ...at(-F / 2, 0, -L / 2, FACE.back) }, side2: { label: '側面（上）', ...at(0, F / 2, -L / 2, FACE.left) } },
        mate: at(0, 0, 0, FACE.bottom),
        joint: hinge({ armature: s.rotorInertia, damping: s.viscous }),
        pins: (['1A', '1B', '2A', '2B'] as const).map((name, i): Pin => ({ role: 'motor', name, label: `線 ${name}`, color: ['#2b6cb0', '#c8322b', '#2f9e44', '#1c1f1e'][i], pos: [F / 2, (i - 1.5) * 0.004, -L + 0.006], dir: [1, 0, 0] })),
      };
    },
  };
}
const P1200 = 'https://www.pololu.com/product/1200', D1200 = 'SOYO SY42STH47-1206A 規格書 https://www.pololu.com/file/0J685/SY42STH47-1206A.pdf';
const P2267 = 'https://www.pololu.com/product/2267', D2267 = 'SOYO SY42STH38-1684A 規格書 https://www.pololu.com/file/0J714/SY42STH38-1684A.pdf';

/** 規格書的拉出轉矩曲線（目視讀圖，C 級，誤差約 ±10%）：[每秒半步數, N·m]。條件：24 V、定電流、半步 */
export const PULL_OUT: Record<string, { source: string; volts: number; amps: number; points: [number, number][] }> = {
  nema17x38: { source: `${D2267}，拉出轉矩曲線目視讀圖`, volts: 24, amps: 1.68, points: [[200, 0.26], [700, 0.3], [1200, 0.24], [2400, 0.225], [4000, 0.195], [5000, 0.185]] },
  nema17x47: { source: `${D1200}，拉出轉矩曲線目視讀圖；低速段比表列保持轉矩還高，曲線本身可能有誤`, volts: 24, amps: 1.2, points: [[200, 0.45], [800, 0.42], [1500, 0.4], [2500, 0.31], [4000, 0.2], [5000, 0.14]] },
};

// ── 步進驅動器（Pololu 載板）
const DRV = 'https://www.pololu.com/product/2133', DRVT = 'TI DRV8825 規格書 SLVSA73F https://www.ti.com/lit/ds/symlink/drv8825.pdf';
const A49 = 'https://www.pololu.com/product/1182', A49T = 'Allegro A4988 規格書（Pololu 代管）https://www.pololu.com/file/0J450/A4988.pdf';

// ── 無刷馬達
const ODM = 'https://docs.odriverobotics.com/v/latest/hardware/odrive-motors.html', ODG = 'ODrive Motor Guide 試算表（ODrive 商店頁連結）https://docs.google.com/spreadsheets/d/12vzz7XVEK6YNIOqH0jAz51F5VUpc-lJEs3mmkWP1H4Y';
const MN = 'https://store.tmotor.com/goods.php?id=334';
/** 外轉子：底座固定、外殼（轉子）跟著轉 */
function outrunner(r: number, h: number, shaftR: number, s: Record<string, number>) {
  const base = h * 0.18;
  const phase = (['A', 'B', 'C'] as const).map((name, i): Pin => ({ role: 'motor', name, label: `相線 ${name}`, color: ['#1c1f1e', '#c8322b', '#d7a400'][i], pos: [r * 0.8 * Math.cos(i * 0.5 - 0.5), r * 0.8 * Math.sin(i * 0.5 - 0.5), base * 0.5], dir: [Math.cos(i * 0.5 - 0.5), Math.sin(i * 0.5 - 0.5), 0] }));
  return {
    pins: phase,
    shapes: [cyl(r * 0.8, base, 'black', [0, 0, base / 2]), cyl(r, h - base, 'alu', [0, 0, base + (h - base) / 2], { moving: true, weight: 1.5 }), decor(cyl(r * 0.6, 0.001, 'red', [0, 0, h + 0.0005], { moving: true })), { ...cyl(shaftR, 0.012, 'silver', [0, 0, h + 0.006], { moving: true }), weight: 0 }],
    frames: { shaft: { label: '輸出軸', ...at(0, 0, h + 0.012), moving: true, shaft: true }, top: { label: '轉子端面', ...at(0, 0, h), moving: true }, base: { label: '安裝座', ...at(0, 0, 0, FACE.bottom) } } as Frames,
    mate: at(0, 0, 0),
    // 空載損失（摩擦）由模擬的無刷模型扣掉；接了電調才有，沒接的馬達當作自由轉
    joint: hinge({ armature: s.rotorInertia }),
  };
}

// ── 電調
const S1 = 'https://docs.odriverobotics.com/v/latest/hardware/s1-datasheet.html', S1P = 'https://eu.odriverobotics.com/shop/odrive-s1';
const XR = 'https://www.hobbywing.com/en/products/xrotor-micro-30a--40a-blheli_32-dshot1200179';

// ── 彈簧（Lee Spring，琴鋼線 ASTM A228）
const LEE_MAT = 'https://leespring.com/spring-materials';
const G_MW = 11.5e6 * PSI, E_MW = 30e6 * PSI;
/** 彈簧線圈外包絡（圓管）對實際線材體積的比例：算重量用 */
const coilFill = (wire: number, od: number, coils: number, length: number) => {
  const D = od - wire, wireVol = ((Math.PI * wire * wire) / 4) * Math.PI * D * coils, env = (Math.PI / 4) * (od * od - (od - 2 * wire) ** 2) * length;
  return wireVol / env;
};
const LC = 'https://www.leespring.com/product/compression-spring-lc026ee01m-music-wire', LE = 'https://www.leespring.com/product/extension-spring-lem080c01m-music-wire', LT = 'https://www.leespring.com/product/torsion-spring-ltl045h04m-music-wire';

// ── 線繩
const SAVA = 'https://www.savacable.com/stainless-steel-cable-bare-7x19-commercial-1363', LEXCO = 'Lexco Cable 鋼索伸長指南 https://lexcocable.com/resources/downloads/wire-rope-stretch-guide', S3I = 'https://www.s3i.co.uk/wire-rope-technical.php';
const AMS = 'https://www.samsonrope.com/amsteel--blue', MDPI = 'Hrabovský et al., Machines 2022, 10(7), 590 https://www.mdpi.com/2075-1702/10/7/590', TIVAR = 'Mitsubishi Chemical TIVAR Arctic UHMW-PE 資料表 https://www.mcam.com/mam/38554/PE-TIVAR%C2%AE%20Arctic%20UHMW-PE_en_US.pdf';
const SAVA_D = 0.063 * INCH, SAVA_KG_M = (0.75 * 0.45359237) / (100 * 0.3048);
/** 線繩外觀：一段直線，兩端各一個接點 */
function line(len: number, dia: number, look: string, weight: number) {
  return {
    shapes: [{ ...cyl(dia / 2, len, look, [0, 0, len / 2]), weight }],
    frames: { a: { label: '致動器端', ...at(0, 0, 0, FACE.bottom) }, b: { label: '負載端', ...at(0, 0, len) } } as Frames,
    mate: at(0, 0, 0),
  };
}
const TENDON_LIMITS = '只是線的規格：模擬裡還不會傳力（線繩行為等主程式接上）。絞盤公式的摩擦適用於固定導槽、包覆管（Bowden），轉動的滑輪要改算軸承摩擦。不算潛變、線的質量分布、彎曲疲勞。';

// ── 氣壓缸（SMC CJ2）與電磁閥（SMC SYJ3000）
const CJ2 = 'SMC CJ2 型錄 CAT.EUS20-226D-UK https://static.smc.eu/pdf/CJ2-Z-D_EU.pdf', OUT = 'SMC 技術資料 Data 3 理論出力 https://ca01.smcworld.com/catalog/BEST-technical-data-en/pdf/6-2-1-m21-43-tech_en.pdf 第 18 頁';
const SYJ = 'SMC SYJ3000 型錄 CAT.EUS11-84B（RS 轉載）https://docs.rs-online.com/014c/A700000013269868.pdf';
/** 直線缸外觀：缸筒沿 +z，桿從上端伸出；關節 0 = 完全縮回 */
function cylinder(r: number, len: number, rodR: number, stroke: number, look: string, s: Record<string, number>) {
  const rodOut = 0.008;
  return {
    shapes: [cyl(r, len, look, [0, 0, len / 2]), { ...cyl(rodR, stroke + rodOut, 'silver', [0, 0, len + (rodOut - stroke) / 2], { moving: true }), weight: 0.3 }],
    frames: { rod: { label: '桿端', ...at(0, 0, len + rodOut), moving: true }, base: { label: '缸底', ...at(0, 0, 0, FACE.bottom) }, side: { label: '缸側面', ...at(r, 0, len / 2, FACE.front) } } as Frames,
    mate: at(0, 0, 0),
    joint: hinge({ type: 'slide', range: [0, stroke], friction: s.Fc, damping: s.cv }),
  };
}
interface Cj2 { bore: number; rod: number; stroke: number; base: number; per15: number; ke: number; minP: number; out: number; inn: number; outA: number; inA: number; air: boolean }
function cj2(o: Cj2): PartType {
  const mass = o.base + (o.per15 * o.stroke) / 15, Fs = o.minP * 1e6 * o.outA * 1e-6;
  const code = `CJ2B${o.bore}-${o.stroke}${o.air ? 'A' : ''}`;
  return {
    name: `氣壓缸 ø${o.bore} × ${o.stroke} mm${o.air ? '（氣緩衝）' : ''}`, group: '馬達', model: `SMC ${code}`,
    desc: `不鏽鋼小型複動氣壓缸，0.5 MPa 時推 ${o.out} N、拉 ${o.inn} N。${o.air ? '兩端有可調氣緩衝。' : '兩端橡膠緩衝墊。'}要配電磁閥與氣源。`,
    limits: `${NOT_SIMULATED}型錄沒有摩擦力，用最低使用壓力反推靜摩擦（上限）；動摩擦、黏滯、死容積是假設。`,
    design: {}, price: null,
    spec: {
      bore: b('缸徑', o.bore / 1000, 'm', CJ2), rod: b('桿徑', o.rod / 1000, 'm', CJ2, { note: '外形尺寸表 D 欄' }), stroke: b('行程', o.stroke / 1000, 'm', CJ2),
      outForce: b('理論推力（0.5 MPa）', o.out, 'N', OUT, { note: `活塞面積 ${o.outA} mm²` }), inForce: b('理論拉力（0.5 MPa）', o.inn, 'N', OUT, { note: `有效面積 ${o.inA} mm²` }),
      minP: b('最低使用壓力', o.minP * 1e6, 'Pa', CJ2), maxP: b('最高使用壓力', 0.7e6, 'Pa', CJ2, { note: 'PDF 抽字為「10.7 MPa」，判定前面的 1 是註腳上標，待目視確認' }),
      maxSpeed: b('活塞速度上限', o.air ? 1 : 0.75, 'm/s', CJ2, { note: '下限 50 mm/s' }), kinetic: b('容許動能', o.ke, 'J', CJ2, { critical: true, note: '超過會損壞緩衝或缸蓋' }),
      cushion: o.air ? b('有效緩衝長度', 0.0094, 'm', CJ2) : b('有效緩衝長度（橡膠墊，不減速）', 0, 'm', CJ2, { note: '標準品是橡膠緩衝墊' }),
      ...(o.air ? { Ccushion: d('緩衝針閥音速傳導', 0.02, 'dm³/(s·bar)', { tol: { range: [0.005, 0.1] }, note: '針閥可調；型錄沒給' }) } : {}),
      Fs: c('靜摩擦', Fs, 'N', `最低使用壓力 ${o.minP} MPa × 活塞面積 ${o.outA} mm²，${CJ2}`, { tol: { range: [Fs * 0.3, Fs] }, critical: true, note: '最低使用壓力含餘裕，實際摩擦較小' }),
      Fc: d('動摩擦', Fs * 0.6, 'N', { tol: { rel: 0.5 } }), cv: d('黏滯摩擦', 20, 'N·s/m', { tol: { rel: 0.5 } }),
      deadA: d('頭側死容積（含接頭）', 0.8e-6, 'm³', { tol: { rel: 0.5 }, note: '另加配管容積：每公尺 ø4 管約 7.5 cm³' }), deadB: d('桿側死容積（含接頭）', 0.8e-6, 'm³', { tol: { rel: 0.5 } }),
      mass: c('重量', mass / 1000, 'kg', `基本 ${o.base} g + 每 15 mm 行程 ${o.per15} g，${CJ2} 第 8 頁`),
    },
    build: ({ s }) => cylinder(o.bore / 2000 + 0.0015, 0.03 + o.stroke / 1000, o.rod / 2000, o.stroke / 1000, 'silver', s),
  };
}
function syj(type: '5/2' | '5/3'): PartType {
  const five2 = type === '5/2';
  return {
    name: `電磁閥 ${type}${five2 ? ' 單電控' : ' 中位封閉'}`, group: '控制與感測', model: `SMC ${five2 ? 'SYJ314' : 'SYJ334'}（底板式 M5）`,
    desc: five2 ? '通電時 P→A、B 排氣；斷電彈簧復歸 P→B。0.35 W 線圈。' : '兩個線圈：一邊伸出、一邊縮回，都不通電時兩口封住（缸停在原位）。',
    limits: `${NOT_SIMULATED}沒有腳位。模型用 P→A 的 C、b 同時算排氣側（型錄排氣側 b 略小）。不算反應時間（型錄 ${five2 ? '15' : '30'} ms 以內）。`,
    design: {}, price: null,
    spec: {
      C: b('音速傳導 C（P→A/B）', five2 ? 0.46 : 0.47, 'dm³/(s·bar)', SYJ, { tol: { rel: 0.15 }, critical: true, note: 'ISO 6358；15% 公差是我方假設' }),
      b: b('臨界壓力比 b（P→A/B）', five2 ? 0.36 : 0.33, '', SYJ),
      Cex: b('音速傳導 C（A/B→排氣）', five2 ? 0.46 : 0.47, 'dm³/(s·bar)', SYJ), bex: b('臨界壓力比 b（A/B→排氣）', five2 ? 0.35 : 0.31, '', SYJ),
      minP: b('最低使用壓力', five2 ? 0.15e6 : 0.2e6, 'Pa', SYJ), maxP: b('最高使用壓力', 0.7e6, 'Pa', SYJ),
      response: b('反應時間上限（0.5 MPa）', five2 ? 0.015 : 0.03, 's', SYJ, { note: '依 JIS B 8375-1981' }), maxHz: b('最高動作頻率', five2 ? 10 : 3, 'Hz', SYJ),
      coilW: b('線圈消耗功率', 0.35, 'W', SYJ, { note: '含指示燈 0.4 W；省電迴路 0.1 W' }), coilV: b('線圈電壓', 24, 'V', SYJ, { note: '另有 12、6、5、3 V' }),
      mass: b('重量（含底板）', five2 ? 0.062 : 0.082, 'kg', SYJ),
    },
    build: () => board(0.0101, five2 ? 0.045 : 0.06, 0.025, 'black'),
  };
}

// ── 液壓：Enerpac RC50 單動缸、Marzocchi ALP1 齒輪泵、自訂方向閥
const RC = 'https://www.enerpac.com/en-us/cylinders/general-purpose-cylinder/RC50', RCC = 'Enerpac RC 系列型錄（MROSupply 轉載）https://docs.mrosupply.com/product_documents/62/64/6264082/0597545795aa4ae7399f1aa67ec28c44c7c34db9_OL5ayO5.pdf';
const ALP = 'Marzocchi ALP 系列型錄（Hydraulics Online 轉載）https://hydraulicsonline.com/wp-content/uploads/2020/10/SERIE-ALP-MARZOCCHI-POMPE_0.pdf', TELLUS = 'Shell Tellus S2 M 46 技術資料（典型值）https://raizenlubrificantes.shell.com.br/shell/uploads/downloads_item/1682-shell_tellus_s2_m46.pdf';
const RC_A = 0.99 * INCH * INCH;

export const ACTUATORS2: Record<string, PartType> = {
  nema17x38: nema17({
    id: 'nema17x38', model: 'Pololu 2267（SOYO SY42STH38-1684A）', length: 0.038, amps: 1.68, volts: 2.8, ohm: 1.65, mh: 3.2, holdNcm: 36, page: P2267, ds: D2267,
    detent: d('定位轉矩', 0.012, 'N·m', { tol: { rel: 0.5 }, note: '規格書與產品頁都沒有；用同尺寸 47 mm 款 200 g·cm 的六成估' }),
    inertia: d('轉子慣量', 54e-7, 'kg·m²', { tol: { rel: 0.3 }, critical: true, note: '規格書沒有；同廠 47 mm 款 68 g·cm² 依長度比例估' }),
    mass: b('重量', 0.285, 'kg', P2267, { tol: { rel: 0.05 } }),
    note: '保持轉矩用規格書 36 N·cm（產品頁 3.7 kg·cm）。',
  }),
  nema17x47: nema17({
    id: 'nema17x47', model: 'Pololu 1200（SOYO SY42STH47-1206A）', length: 0.047, amps: 1.2, volts: 4, ohm: 3.3, mh: 2.8, holdNcm: 31.1, page: P1200, ds: D1200,
    detent: b('定位轉矩', 0.0196, 'N·m', D1200, { note: '200 g·cm' }),
    inertia: b('轉子慣量', 68e-7, 'kg·m²', D1200, { critical: true, note: '68 g·cm²' }),
    mass: b('重量', 0.365, 'kg', D1200, { tol: { rel: 0.05 }, note: '產品頁寫 350 g，兩者不一致；取規格書' }),
    wires: '六線馬達（Pololu 1200 產品頁「six color-coded wires」）：接雙極驅動器時兩相繞組的頭尾接 1A、1B、2A、2B，中心抽頭黃、白兩條不接。規格表的 1.2 A、3.3 Ω 只寫「Per coil」，可能是半繞組值（未證實）：若是，兩段串聯時約 6.6 Ω、4 倍電感、額定約 0.85 A。要實測紅–藍與紅–白間的電阻再決定。',
    note: '保持轉矩 3.17 kg·cm（規格書；產品頁 3.2 kg·cm）。規格書的拉出曲線低速段（約 45 N·cm）比保持轉矩還高，彼此矛盾。機身長規格書 47 mm、產品頁 48 mm。',
  }),

  drv8825: {
    name: '步進驅動器 DRV8825', group: '控制與感測', model: 'Pololu 2133（TI DRV8825）',
    desc: 'STEP／DIR 控制，最多 1/32 細分，8.2–45 V。用電位器設定電流（電流 = VREF × 2）。',
    device: 'stepDriver',
    limits: 'STEP 腳用 MicroPython 的 PWM 送脈衝（頻率＝每秒步數，占空比 50%），單純翻轉 GPIO 的脈衝在模擬步長內會漏算；DIR 高＝正轉。RESET、SLEEP 板上下拉，兩支都要接高才會動（Pololu 2133 原文）；EN 低電位致能，板上下拉，可以不接。斬波用平均電壓近似，不模擬衰減模式的電流失真。細分腳 M0–M2 用設計欄位「細分」代表，沒有畫出。',
    design: { micro: { label: '細分', unit: '', value: 16, min: 1, max: 32, int: true, options: [[1, '全步'], [2, '1/2'], [4, '1/4'], [8, '1/8'], [16, '1/16'], [32, '1/32']] }, amps: { label: '設定電流', unit: '', value: 1, min: 0.1, max: 2.2 } },
    price: null,
    spec: {
      minV: b('最低供電', 8.2, 'V', DRV), maxV: b('最高供電', 45, 'V', DRV),
      maxCurrent: b('不加散熱的電流上限（約）', 1.5, 'A', DRV, { critical: true, note: '原廠寫「up to approximately 1.5 A per phase without a heat sink」' }),
      maxCurrentCooled: b('加散熱後的電流上限', 2.2, 'A', DRV, { note: '原廠寫「up to 2.2 A per coil with sufficient additional cooling」；受檢流電阻限制' }),
      rds: c('上下橋導通電阻和', 0.4, 'Ω', `高側 0.2 Ω + 低側 0.2 Ω（25 °C 典型），${DRVT}`, { tol: { range: [0.4, 0.64] }, note: '85 °C 時典型各 0.25 Ω、最大 0.32 Ω' }),
      quiescent: b('靜態電流', 0.005, 'A', DRVT, { note: '典型 5 mA，最大 8 mA（24 V）' }),
      microsteps: b('最大細分', 32, '', DRV), sense: b('檢流電阻', 0.1, 'Ω', DRV),
      mass: b('重量', 0.0016, 'kg', 'https://www.pololu.com/product/2133/specs', { note: '不含排針' }),
      ...boardHeat({ power: 1.5 ** 2 * 0.4, how: '1.5 A 細分運轉（兩相合計銅損 = I² × 導通電阻和）', shut: 150, shutSrc: DRVT, shutNote: '晶片溫度，取最小值；典型 160 °C' }),
    },
    build: () => board(0.0152, 0.0203, 0.0016, 'pcb', padRow([['VMOT', { role: 'supply', min: 8.2, max: 45 }, '馬達電源 VMOT'], ['GND', { role: 'gnd' }], ['STEP', { role: 'in' }], ['DIR', { role: 'in' }], ['EN', { role: 'in', pull: 'down' }, 'EN（低＝致能）'], ['RST', { role: 'in', pull: 'down' }, 'RESET（高＝運作）'], ['SLP', { role: 'in', pull: 'down' }, 'SLEEP（高＝運作）'], ['1A', { role: 'bridge' }], ['1B', { role: 'bridge' }], ['2A', { role: 'bridge' }], ['2B', { role: 'bridge' }]], 0.0064, 0.0203, 0.0016)),
  },
  a4988: {
    name: '步進驅動器 A4988', group: '控制與感測', model: 'Pololu 1182（Allegro A4988）',
    desc: 'STEP／DIR 控制，最多 1/16 細分，8–35 V，邏輯 3–5.5 V。電流 = VREF ÷（8 × 0.068 Ω）。',
    device: 'stepDriver',
    limits: 'STEP 腳用 MicroPython 的 PWM 送脈衝（頻率＝每秒步數，占空比 50%）；DIR 高＝正轉。RST 浮接，要接高（Pololu 1182 建議接到旁邊的 SLP）；SLP 由晶片內部上拉（Pololu 2133 頁：「the A4988 has an internal pull-up on its SLEEP pin」），可以不接；EN 浮接（A4988 的 ENABLE 沒有內部下拉），要接 GND 或 ESP32。VDD 要接 3–5.5 V 邏輯電源。細分腳 MS1–MS3 用設計欄位「細分」代表，沒有畫出。',
    design: { micro: { label: '細分', unit: '', value: 16, min: 1, max: 16, int: true, options: [[1, '全步'], [2, '1/2'], [4, '1/4'], [8, '1/8'], [16, '1/16']] }, amps: { label: '設定電流', unit: '', value: 0.8, min: 0.1, max: 2 } },
    price: null,
    spec: {
      minV: b('最低供電', 8, 'V', A49), maxV: b('最高供電', 35, 'V', A49), logicMin: b('邏輯最低', 3, 'V', A49), logicMax: b('邏輯最高', 5.5, 'V', A49),
      maxCurrent: b('不加散熱的電流上限（約）', 1, 'A', A49, { critical: true, note: '原廠寫「up to approximately 1 A per phase without a heat sink」' }),
      maxCurrentCooled: b('加散熱後的電流上限', 2, 'A', A49),
      rds: c('上下橋導通電阻和', 0.64, 'Ω', `source 320 + sink 320 mΩ（典型，1.5 A），${A49T}`, { tol: { range: [0.64, 0.86] }, note: '最大各 430 mΩ；PDF 抽字時單位符號遺失，依數量級判定為 mΩ' }),
      quiescent: c('靜態電流', 0.012, 'A', `馬達端最大 4 mA + 邏輯端最大 8 mA，${A49T}`, { note: '兩個都是最大值，實際較小' }),
      microsteps: b('最大細分', 16, '', A49), sense: b('檢流電阻', 0.068, 'Ω', A49, { note: '2017 年以後的版本；更早是 0.05 Ω' }),
      mass: b('重量', 0.0013, 'kg', 'https://www.pololu.com/product/1182/specs', { note: '不含排針' }),
      ...boardHeat({ power: 1 ** 2 * 0.64, how: '1 A 細分運轉', shut: 165, shutSrc: A49T, shutNote: '典型值（規格書沒有最小值），遲滯 15 °C' }),
    },
    build: () => board(0.0152, 0.0203, 0.0016, 'pcb', padRow([['VMOT', { role: 'supply', min: 8, max: 35 }, '馬達電源 VMOT'], ['GND', { role: 'gnd' }], ['VDD', { role: 'supply', min: 3, max: 5.5 }, '邏輯電源 VDD'], ['STEP', { role: 'in' }], ['DIR', { role: 'in' }], ['EN', { role: 'in' }, 'EN（低＝致能，浮接）'], ['RST', { role: 'in' }, 'RESET（高＝運作，浮接）'], ['SLP', { role: 'in', pull: 'up' }, 'SLEEP（高＝運作，晶片內部上拉）'], ['1A', { role: 'bridge' }], ['1B', { role: 'bridge' }], ['2A', { role: 'bridge' }], ['2B', { role: 'bridge' }]], 0.0064, 0.0203, 0.0016)),
  },

  d5065: {
    name: '無刷外轉子馬達 270 KV', group: '馬達', model: 'ODrive D5065 270KV',
    desc: '機器人關節常用的大扭矩無刷馬達，每安培 0.031 N·m，配 FOC 驅動器（例如 ODrive S1）。',
    device: 'bldc',
    limits: `要配 FOC 驅動器（例如 ODrive S1），但 S1 還沒有腳位，所以這顆目前接不起來、不會轉。外形尺寸原廠沒給，用型號 50×65 mm 示意。轉子慣量、空載電流原廠沒給（D）。不算齒槽轉矩。`,
    design: {}, price: null,
    spec: {
      kv: b('KV', 270, 'rpm/V', ODM, { tol: { rel: 0.1 }, critical: true, note: '原廠註：電壓為線間振幅；±10% 是我方假設' }),
      torqueConstant: b('每安培扭矩（相電流振幅）', 0.031, 'N·m/A', ODM, { critical: true, note: '= 8.27 ÷ KV，與模型的 (√3/2)·Ke 一致' }),
      resistance: c('線間電阻', 0.078, 'Ω', `相對中性點 39 mΩ × 2（Y 接），${ODM}`, { tol: { rel: 0.1 }, critical: true }),
      inductance: c('線間電感', 32e-6, 'H', `相對中性點 16 µH × 2，${ODM}`, { tol: { rel: 0.2 } }),
      polePairs: b('極對數', 7, '', ODM),
      continuous: b('連續電流（自然對流）', 45, 'A', ODM, { critical: true, note: '強制風冷 65 A' }), peakCurrent: b('瞬間電流（3 秒）', 85, 'A', ODM),
      maxVolts: b('最高電壓', 32, 'V', ODG),
      noLoadCurrent: d('空載電流', 0.6, 'A', { tol: { range: [0.3, 1.5] }, note: '原廠沒給；決定空載損失與最高轉速' }),
      friction: d('空載摩擦扭矩', 0.6 * 0.0306, 'N·m', { tol: { range: [0.009, 0.046] }, note: '空載電流 × (√3/2)·Ke，跟著空載電流的假設' }),
      rotorInertia: d('轉子慣量', 9e-5, 'kg·m²', { tol: { range: [5e-5, 1.5e-4] }, critical: true, note: '外殼約 150 g × 半徑 24 mm 平方的量級估計' }),
      mass: b('重量', 0.42, 'kg', ODG, { note: '只在 ODrive 自己的試算表看到，文件頁沒有' }),
      ...windings({ rwh: 1, rha: 3, tauW: 40, tauH: 900, tmax: 120, tmaxNote: '原廠沒有標示；內建 NTC 10k 熱敏電阻可量溫' }),
    },
    build: ({ s }) => outrunner(0.025, 0.053, 0.004, s),
  },
  mn3110: {
    name: '無刷外轉子馬達 700 KV', group: '馬達', model: 'T-Motor MN3110 KV700',
    desc: '多旋翼常用的 31 mm 定子無刷馬達，3–6S 鋰電，配航模電調（六步換相）。',
    device: 'bldc',
    limits: `三條相線 A、B、C 接電調的 A、B、C；換任兩條線就反轉。原廠沒有寫內阻是線間還是每相（航模業界多量兩線間，這裡當線間）。電感、轉子慣量、溫度上限原廠沒給。`,
    design: {}, price: null,
    spec: {
      kv: b('KV', 700, 'rpm/V', MN, { tol: { rel: 0.1 }, critical: true, note: '±10% 是我方假設' }),
      resistance: b('內阻（當作線間）', 0.092, 'Ω', MN, { tol: { rel: 0.15 }, critical: true }),
      noLoadCurrent: b('空載電流（10 V）', 0.3, 'A', MN, { tol: { rel: 0.3 } }), noLoadVolts: b('空載電流的量測電壓', 10, 'V', MN),
      polePairs: c('極對數', 7, '', `12N14P：14 極 ÷ 2，${MN}`),
      maxCurrent: b('最大連續電流（180 秒）', 21, 'A', MN, { critical: true, note: '原廠標 180S，不是無限時間' }), maxPower: b('最大功率（180 秒）', 466, 'W', MN),
      friction: c('空載摩擦扭矩', 0.3 / (700 * RPM), 'N·m', '空載電流 0.3 A × Ke（= 1 ÷ KV 換成 rad/s）', { tol: { rel: 0.4 } }),
      rotorInertia: d('轉子慣量', 1.2e-5, 'kg·m²', { tol: { range: [6e-6, 2.5e-5] }, critical: true, note: '外殼約 40 g × 半徑 17 mm 平方的量級估計' }),
      mass: b('重量（不含線）', 0.08, 'kg', MN, { note: '含 600 mm 線 99 g' }),
      ...windings({ rwh: 2, rha: 6, tauW: 20, tauH: 400, tmax: 120, tmaxNote: '原廠沒有標示' }),
    },
    build: ({ s }) => outrunner(0.01885, 0.0285, 0.002, s),
  },

  odriveS1: {
    name: 'FOC 馬達驅動器 S1', group: '控制與感測', model: 'ODrive S1',
    desc: '12–48 V 無刷伺服驅動器，扭力、速度、位置控制；USB、UART、STEP/DIR、PWM、CAN。內建磁編碼器。',
    limits: `${NOT_SIMULATED}沒有腳位。瞬間電流 40–80 A 是韌體依電壓限制的曲線，這裡取上限。最大調變深度 78%，模型的電壓圓（Vdc/√3）要再乘上它。`,
    design: {}, price: null,
    spec: {
      minV: b('最低供電', 12, 'V', S1), maxV: b('最高供電（典型範圍上限）', 48, 'V', S1, { note: '絕對最大 50.5 V' }),
      continuous: b('連續電流（加散熱板）', 40, 'A', S1P, { critical: true, note: '沒有散熱板約 20 A（規格書表格）' }), peak: b('瞬間電流上限', 80, 'A', S1, { note: '40–80 A，依電壓' }),
      modulation: b('最大調變深度', 0.78, '', S1), reversible: c('可反轉', 1, '', `伺服驅動器提供扭力、速度、位置控制，${S1P}`),
      ron: d('導通電阻（路徑合計）', 0.004, 'Ω', { tol: { range: [0.002, 0.01] }, note: '原廠沒給' }), quiescent: d('待機電流', 0.08, 'A'),
      mass: b('重量（無端子台）', 0.035, 'kg', S1P, { note: '有端子台 55 g' }),
      rth: d('熱阻：晶片到空氣', 3, 'K/W', { tol: { rel: 0.5 }, critical: true }), tau: d('升溫時間常數', 60, 's'), tshut: d('過熱保護溫度', 100, '°C', { note: '原廠沒寫' }),
    },
    build: () => board(0.066, 0.05, 0.012),
  },
  xrotor40: {
    name: '無刷電調 40 A', group: '控制與感測', model: 'Hobbywing XRotor Micro 40A BLHeli_32',
    desc: '3–6S 鋰電，連續 40 A、瞬間 60 A，吃 1–2 ms 油門脈寬或 DShot。六步換相，沒有 BEC。',
    device: 'esc',
    limits: `SIG 吃 50–400 Hz 的 1000–2000 µs 脈寬（MicroPython 的 PWM）；開機要先送 1000 µs 以下約 0.3 秒才會解鎖（BLHeli_32 的解鎖程序），之前不轉。DShot 數位油門沒有模擬。瞬間電流原廠沒寫持續多久。原廠頁沒有寫支援 3D（反轉），當作不能反轉。`,
    design: {}, price: null,
    spec: {
      continuous: b('連續電流', 40, 'A', XR, { critical: true }), peak: b('瞬間電流', 60, 'A', XR, { note: '持續時間原廠沒寫' }),
      cellsMin: b('最少鋰電串數', 3, 'S', XR), cellsMax: b('最多鋰電串數', 6, 'S', XR), maxV: c('最高供電', 25.2, 'V', '6S × 4.2 V（鋰聚合物充飽）'),
      reversible: d('可反轉（3D）', 0, '', { note: '原廠頁沒寫；BLHeli_32 韌體本身支援 3D' }),
      ron: d('導通電阻（路徑合計）', 0.006, 'Ω', { tol: { range: [0.003, 0.012] } }), quiescent: d('待機電流', 0.05, 'A'),
      mass: b('重量', 0.0115, 'kg', XR),
      rth: d('熱阻：晶片到空氣', 8, 'K/W', { tol: { rel: 0.5 }, critical: true, note: '原廠沒給；多旋翼裝在螺旋槳下方有風' }), tau: d('升溫時間常數', 20, 's'), tshut: d('過熱保護溫度', 110, '°C', { note: '原廠有過熱保護但沒寫溫度' }),
    },
    build: () => board(0.0327, 0.0184, 0.0062, 'pcbBlack', padRow([['V+', { role: 'supply', min: 9, max: 25.2 }, '電源 V+（下限 3S × 3.0 V，C 推導）'], ['GND', { role: 'gnd' }], ['SIG', { role: 'in' }, '油門 SIG'], ['A', { role: 'bridge' }, '馬達 A'], ['B', { role: 'bridge' }, '馬達 B'], ['C', { role: 'bridge' }, '馬達 C']], 0.0140, 0.0184, 0.0062)),
  },

  springLC026: {
    name: '壓縮彈簧 9.5 × 12.7 mm', group: '關節', model: 'Lee Spring LC 026EE 01M', material: 'steel',
    desc: '琴鋼線、兩端磨平，1.09 N/mm。裝在滑軌上當彈簧；裝好時的長度可以小於自由長（預壓）。',
    limits: '模擬用滑動關節的線性彈簧：超過自由長後彈簧應該脫離，這裡用關節上限擋住；密著長用關節下限擋住。',
    design: { installed: mm('裝好時長度', 12, 3.2, 12.7) },
    price: null,
    spec: {
      rate: b('彈簧常數', 1092, 'N/m', LC, { tol: { range: [982, 1202] }, critical: true, note: '原廠 1.092 ± 0.11 N/mm' }),
      free: b('自由長', 0.0127, 'm', LC, { tol: { range: [0.01224, 0.01316] } }), solid: b('密著長', 0.00312, 'm', LC), solidLoad: b('密著時負載', 10.47, 'N', LC),
      wire: b('線徑', 0.00066, 'm', LC), od: b('外徑', 0.00953, 'm', LC, { note: '±0.2 mm；建議孔徑 9.93 mm、心軸 7.85 mm' }), coils: b('總圈數', 4.58, '', LC), active: b('有效圈數', 2.58, '', LC),
      G: c('剪力模數', G_MW, 'Pa', `琴鋼線 11.5 × 10⁶ psi，${LEE_MAT}`),
      damping: d('阻尼', 0.5, 'N·s/m', { tol: { range: [0, 2] }, note: '線圈間的摩擦很小，主要防止數值振盪' }),
    },
    build: ({ d: p, s }) => {
      const L = p.installed, w = coilFill(s.wire, s.od, s.coils, s.free);
      return {
        shapes: [{ ...cyl(s.od / 2, L, 'silver', [0, 0, L / 2], { ri: s.od / 2 - s.wire }), weight: w }, decor(cyl(s.od / 2, 0.0005, 'silver', [0, 0, L - 0.00025], { moving: true }))],
        frames: { top: { label: '活動端', ...at(0, 0, L), moving: true }, bottom: { label: '固定端', ...at(0, 0, 0, FACE.bottom) } },
        mate: at(0, 0, 0),
        joint: hinge({ type: 'slide', range: [s.solid - L, s.free - L], stiffness: s.rate, rest: s.free - L, damping: s.damping }),
      };
    },
  },
  springLEM080: {
    name: '拉伸彈簧 6.3 × 15.5 mm', group: '關節', model: 'Lee Spring LEM080C 01M', material: 'steel',
    desc: '琴鋼線、兩端標準掛環，3.84 N/mm、初拉力 3.25 N。只能拉。',
    limits: '模擬用滑動關節的線性彈簧，把初拉力換成自然位置的偏移；短於自由長時線圈靠緊，用關節下限擋住。掛環的應力集中沒有檢查。',
    design: { installed: mm('裝好時長度', 17, 15.5, 21.08) },
    price: null,
    spec: {
      rate: b('彈簧常數', 3840, 'N/m', LE, { tol: { range: [3460, 4220] }, critical: true, note: '原廠 3.84 ± 0.38 N/mm' }),
      initial: b('初拉力', 3.25, 'N', LE, { tol: { range: [2.6, 3.9] }, note: '±0.65 N' }),
      free: b('自由長（掛環內側）', 0.01549, 'm', LE, { tol: { range: [0.01473, 0.01625] } }), maxLength: b('最大拉伸長度', 0.02108, 'm', LE), maxLoad: b('最大負載', 24.51, 'N', LE),
      maxExtension: c('最大伸長量', 0.02108 - 0.01549, 'm', '最大拉伸長度 − 自由長'),
      wire: b('線徑', 0.00079, 'm', LE), od: b('外徑', 0.0063, 'm', LE), coils: b('總圈數', 6.2, '', LE), body: b('本體長', 0.00605, 'm', LE),
      damping: d('阻尼', 0.5, 'N·s/m', { tol: { range: [0, 2] } }),
    },
    build: ({ d: p, s }) => {
      const L = p.installed, w = coilFill(s.wire, s.od, s.coils, L);
      return {
        shapes: [{ ...cyl(s.od / 2, L, 'silver', [0, 0, L / 2], { ri: s.od / 2 - s.wire }), weight: w }],
        frames: { top: { label: '活動端掛環', ...at(0, 0, L), moving: true }, bottom: { label: '固定端掛環', ...at(0, 0, 0, FACE.bottom) } },
        mate: at(0, 0, 0),
        joint: hinge({ type: 'slide', range: [s.free - L, s.maxLength - L], stiffness: s.rate, rest: s.free - L - s.initial / s.rate, damping: s.damping }),
      };
    },
  },
  springLTL045: {
    name: '扭轉彈簧 14.6 mm 180°', group: '關節', model: 'Lee Spring LTL045H 04M', material: 'steel',
    desc: '琴鋼線、左旋、5 圈，兩腳 50.8 mm，自由角 180°。轉 180° 時 243 N·mm。適合夾爪、門片回位。',
    limits: '模擬用轉動關節的線性彈簧；只能往捲緊方向受力，反方向用關節下限擋住（腳靠在擋銷上）。原廠頁的單位標籤寫錯（扭矩寫成 N/mm），數值用最大扭矩 ÷ 角度核對過。',
    design: { mandrel: mm('心軸半徑', 4.9, 1, 6) },
    price: null,
    spec: {
      rate: c('扭轉剛性', 242.92e-3 / Math.PI, 'N·m/rad', `最大扭矩 242.92 N·mm ÷ 最大轉角 180°（${LT} 另標 1.34 N·mm/°，一致）`, { tol: { rel: 0.1 }, critical: true }),
      maxTorque: b('最大扭矩', 0.24292, 'N·m', LT), maxAngle: b('到最大扭矩的轉角', Math.PI, 'rad', LT, { note: '180°' }),
      wire: b('線徑', 0.00114, 'm', LT), od: b('外徑', 0.01461, 'm', LT, { note: '建議心軸 9.91 mm' }), coils: b('圈數', 5, '', LT), legs: b('腳長', 0.0508, 'm', LT), body: b('本體長', 0.00711, 'm', LT),
      E: c('楊氏模數', E_MW, 'Pa', `琴鋼線 30 × 10⁶ psi，${LEE_MAT}`),
      damping: d('阻尼', 1e-5, 'N·m·s/rad'),
    },
    build: ({ s }) => {
      const h = s.body, w = coilFill(s.wire, s.od, s.coils, h);
      return {
        shapes: [{ ...cyl(s.od / 2, h, 'silver', [0, 0, h / 2], { ri: s.od / 2 - s.wire }), weight: w }, { ...box([s.legs, s.wire, s.wire], 'silver', [s.legs / 2, 0, h], { moving: true }), weight: 0 }, decor(box([s.legs, s.wire, s.wire], 'silver', [-s.legs / 2, 0, 0]))],
        frames: { arm: { label: '活動腳', ...at(s.legs, 0, h), moving: true }, axis: { label: '轉軸', ...at(0, 0, h), moving: true, shaft: true }, bottom: { label: '固定端', ...at(0, 0, 0, FACE.bottom) } },
        mate: at(0, 0, 0),
        joint: hinge({ range: [0, s.maxAngle], stiffness: s.rate, rest: 0, damping: s.damping }),
      };
    },
  },

  cable7x19: {
    name: '不鏽鋼鋼索 1.6 mm 7×19', group: '引擎與傳動', model: 'Sava 7x19 302/304 0.063"（Part 2065）', material: 'steel',
    desc: '細鋼索，斷裂強度 2.1 kN。拉線驅動、Bowden 線、腱驅動手指。',
    limits: TENDON_LIMITS,
    design: { len: mm('長度', 300, 10, 5000) },
    price: null,
    spec: {
      diameter: b('直徑', SAVA_D, 'm', SAVA, { note: '0.063 in' }),
      breaking: b('最小斷裂強度', 480 * LB, 'N', SAVA, { critical: true, note: '480 lb' }),
      linearMass: b('每公尺重量', SAVA_KG_M, 'kg/m', SAVA, { note: '0.75 lb / 100 ft' }),
      EA: c('軸向剛性 E·A', (SAVA_D / INCH) ** 2 / (0.0000162 * 0.01) * LB, 'N', `${LEXCO}：彈性伸長 % = 負載（lb）× 0.0000162 ÷ 直徑²（in），7×19 302/304 不鏽鋼`, { tol: { range: [45e3, 110e3] }, critical: true, note: `另一個來源 ${S3I} 的典型 E = 47.5 GPa 乘上金屬截面約 1.0 mm²，只有一半左右；需要實測` }),
      mu: c('對鋼導槽的摩擦係數', 0.35, '', `${MDPI}：φ6 鋼索在半圓鋼槽、乾燥 0.34，V 槽 0.35`, { tol: { range: [0.1, 0.56] }, note: '上油時 0.10–0.17；論文是 φ6–8 mm 鋼索，不是這條' }),
      minSheave: c('建議最小滑輪直徑', 25 * SAVA_D, 'm', `7×19 為鋼索直徑 25 倍，${S3I}`),
    },
    build: ({ d: p, s }) => line(p.len, s.diameter, 'steel', s.linearMass / (7850 * (Math.PI / 4) * s.diameter ** 2)),
  },
  dyneema25: {
    name: 'Dyneema 編織線 2.5 mm', group: '引擎與傳動', model: 'Samson AmSteel-Blue 7/64"',
    desc: '超高分子量聚乙烯（Dyneema）編織線，平均斷裂 7.1 kN、比鋼索輕很多。肌腱、繩驅動關節。',
    limits: `${TENDON_LIMITS}伸長不是線性：10% 斷裂負載時 0.46%、30% 時 0.96%，這裡取 20% 處的割線剛性。材料表沒有 UHMWPE，重量用 0.5 m 計，改長度不會跟著變。熔點 140 °C、80 °C 以上強度下降（Marlow D12 資料表）。`,
    design: { len: mm('長度', 500, 10, 5000) },
    price: null,
    spec: {
      diameter: b('直徑', 0.0025, 'm', AMS, { note: '7/64 in' }),
      breaking: b('最小斷裂強度', 1400 * LB, 'N', AMS, { critical: true, note: '1,400 lb（有插接）；平均 1,600 lb' }),
      linearMass: b('每公尺重量', 0.0045, 'kg/m', AMS, { note: '0.45 kg / 100 m' }),
      mass: c('重量（0.5 m）', 0.5 * 0.0045, 'kg', '每公尺重量 × 0.5 m'),
      EA: c('軸向剛性 E·A（20% 斷裂負載處割線）', (0.2 * 1600 * LB) / 0.007, 'N', `${AMS}：平均斷裂 1,600 lb 的 20% 時彈性伸長 0.70%`, { tol: { range: [155e3, 222e3] }, critical: true, note: '10% 處約 155 kN、30% 處約 222 kN' }),
      mu: c('對鋼或 PTFE 導槽的摩擦係數', 0.15, '', `${TIVAR}：UHMW-PE 塊材對鋼動摩擦 0.10–0.20`, { tol: { range: [0.05, 0.25] }, note: '塊材資料，不是編織線；編織線在 PTFE 套管內的係數沒有公開數值' }),
    },
    build: ({ d: p, s }) => line(p.len, s.diameter, 'white', 1),
  },

  cj2b16x45: cj2({ bore: 16, rod: 5, stroke: 45, base: 46, per15: 7, ke: 0.09, minP: 0.06, out: 101, inn: 90.5, outA: 201, inA: 181, air: false }),
  cj2b16x45a: cj2({ bore: 16, rod: 5, stroke: 45, base: 66, per15: 7, ke: 0.18, minP: 0.1, out: 101, inn: 90.5, outA: 201, inA: 181, air: true }),
  cj2b10x30: cj2({ bore: 10, rod: 4, stroke: 30, base: 22, per15: 4, ke: 0.035, minP: 0.06, out: 39.3, inn: 33, outA: 78.5, inA: 66, air: false }),
  syj314: syj('5/2'),
  syj334: syj('5/3'),

  rc50: {
    name: '液壓千斤頂缸 5 ton（45 kN）', group: '馬達', model: 'Enerpac RC50',
    desc: '單動、彈簧回程，700 bar 時推 45 kN、行程 16 mm。重型夾持、壓床、大負載升降。要配泵、閥與溢流閥。',
    limits: `${NOT_SIMULATED}回程彈簧力型錄沒給（D）。缸徑由有效面積換算。單動缸只能推。`,
    design: {}, price: null,
    spec: {
      area: b('有效面積', RC_A, 'm²', RCC, { note: '0.99 in²' }),
      bore: c('等效缸徑', Math.sqrt((4 * RC_A) / Math.PI), 'm', '√(4 × 有效面積 ÷ π)'), rod: c('桿徑（單動：等於缸徑）', Math.sqrt((4 * RC_A) / Math.PI), 'm', '單動缸沒有桿側油室，模型用桿徑 = 缸徑表示'),
      stroke: b('行程', 0.016, 'm', RCC, { note: '0.63 in' }), maxP: b('最高使用壓力', 700e5, 'Pa', RCC, { critical: true, note: '10,000 psi' }),
      capacity: b('最大出力', 45e3, 'N', RCC, { note: '型錄標 5 ton（美噸）＝ 45 kN；= 700 bar × 有效面積' }), oil: b('油容量', 0.62 * INCH ** 3, 'm³', RCC),
      spring: d('回程彈簧剛性', 5e4, 'N/m', { tol: { rel: 0.5 } }), springPreload: d('回程彈簧預壓', 200, 'N', { tol: { rel: 0.5 }, note: '型錄只寫彈簧回程' }),
      deadA: d('油室死容積（含接頭）', 2e-6, 'm³', { tol: { rel: 0.5 } }), deadB: d('桿側死容積', 1e-6, 'm³', { note: '單動缸沒有；給一點避免除以零' }),
      leak: d('內洩漏係數', 0, 'm³/(s·Pa)', { note: '單動缸只有一個油室' }),
      Fs: d('靜摩擦', 150, 'N', { tol: { rel: 0.5 } }), Fc: d('動摩擦', 100, 'N', { tol: { rel: 0.5 } }), cv: d('黏滯摩擦', 2000, 'N·s/m', { tol: { rel: 0.5 } }),
      mass: b('重量', 2.2 * 0.45359237, 'kg', RC, { note: '2.2 lb' }),
    },
    build: ({ s }) => cylinder((2.31 * INCH) / 2, 1.63 * INCH - 0.008, (1 * INCH) / 2, s.stroke, 'red', s),
  },
  alp1: {
    name: '液壓齒輪泵 1.4 cm³/rev', group: '引擎與傳動', model: 'Marzocchi ALP1-D-2',
    desc: '1500 rpm 時 2.0 L/min，連續 250 bar。軸可接馬達或引擎；配溢流閥與方向閥使用。系統用油的數值也放在這裡（Shell Tellus S2 M 46）。',
    limits: `${NOT_SIMULATED}重量與外形型錄沒給（外形示意）。效率是原廠「參考值」。油的體積模數沒有原廠資料，用礦物油常見值；有軟管時有效值更低。`,
    design: {}, price: null,
    spec: {
      disp: b('排量', 1.4e-6, 'm³/rev', ALP + ' 第 15 頁', { critical: true }),
      flow1500: b('流量（1500 rpm）', 2 / 60000, 'm³/s', ALP + ' 第 15 頁', { note: '2.0 L/min' }),
      maxP: b('最高連續壓力 P1', 250e5, 'Pa', ALP + ' 第 15 頁', { critical: true, note: '間歇 270 bar、峰值 290 bar' }),
      maxRpm: b('最高轉速', 6000 * RPM, 'rad/s', ALP + ' 第 15 頁'), minRpm: d('最低轉速', 800 * RPM, 'rad/s', { note: '型錄寫 600 或 800 rpm 依尺寸，沒確認這型是哪個；取較嚴的' }),
      etaV: b('容積效率', 0.95, '', ALP + ' 第 12 頁', { tol: { range: [0.9, 0.97] }, note: '原廠標參考值，1000–2000 rpm' }),
      etaM: b('機械液壓效率', 0.85, '', ALP + ' 第 12 頁', { tol: { range: [0.8, 0.9] }, note: '參考值；冷機 0.80' }),
      rho: b('油密度（15 °C）', 879, 'kg/m³', TELLUS), nu: b('油動黏度（40 °C）', 46e-6, 'm²/s', TELLUS, { note: '0 °C 580 cSt、100 °C 6.7 cSt；模型黏度固定' }),
      beta: d('有效體積模數', 1.4e9, 'Pa', { tol: { range: [0.7e9, 1.8e9] }, critical: true, note: '純礦物油約 1.4–1.8 GPa；橡膠軟管與混入空氣會降到一半以下' }),
      mass: d('重量', 1.1, 'kg', { tol: { rel: 0.3 } }),
    },
    build: () => ({
      shapes: [box([0.06, 0.07, 0.06], 'alu', [0, 0, -0.03]), { ...cyl(0.006, 0.02, 'steel', [0, 0, 0.01], { moving: true }), weight: 0 }],
      frames: { shaft: { label: '泵軸', ...at(0, 0, 0.02), moving: true, shaft: true }, face: { label: '安裝面', ...at(0, 0, 0) }, bottom: { label: '底面', ...at(0, 0, -0.06, FACE.bottom) } },
      mate: at(0, 0, 0, FACE.bottom), joint: hinge({ armature: 1e-5 }),
    }),
  },
  hydValve: {
    name: '液壓方向閥（自訂）', group: '控制與感測', model: undefined,
    desc: '中位封閉的比例或開關方向閥，加上溢流閥。自己填額定流量、溢流壓力與線圈。找到真實型號後換成規格書數值。',
    limits: `${NOT_SIMULATED}預設數值全部是假設，不代表任何買得到的產品。`,
    design: {}, price: null,
    spec: {
      Qn: d('額定流量', 10 / 60000, 'm³/s', { critical: true, note: '10 L/min' }), dpn: d('額定流量的壓降', 10e5, 'Pa', { note: '每個閥口 10 bar' }),
      crack: d('溢流閥開啟壓力', 150e5, 'Pa', { critical: true }), reliefGrad: d('溢流閥覆壓梯度', 1e10, 'Pa/(m³/s)', { note: '每多 1 L/min 升 1.7 bar' }),
      coilW: d('線圈功率', 18, 'W'), coilV: d('線圈電壓', 24, 'V'), mass: d('重量', 1.5, 'kg', { tol: { rel: 0.3 } }),
    },
    build: () => board(0.05, 0.1, 0.05, 'black'),
  },
};
