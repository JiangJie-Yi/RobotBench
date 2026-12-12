/**
 * 真實車輛電氣架構的零件：電瓶、保險絲、繼電器、低邊驅動、5 V 緩衝、感測器電源、
 * 噴油嘴、點火線圈、電子節氣門、油泵、曲軸／凸輪感測器、起動馬達、線性伺服致動器、類比調理板。
 *
 * 每個零件都有原廠規格書或原廠頁面；數值查詢日期 2026-12-12。原廠沒給的值標 C（寫推算方式）或 D（寫明是假設）。
 * 只用現有 device：電瓶 battery、感測器 5 V 穩壓 regulator；其他零件沒有 device，
 * 模擬器目前只算重量與接線檢查，要怎麼接進模擬見 notes/handoff/automotive.md。
 *
 * 腳位角色的用法（讓 circuit.ts 不改也能檢查）：
 * - 保險絲、繼電器觸點、主電源開關：輸入腳 supply、輸出腳 source（needs），電壓往下游傳。
 * - 低邊開關的負載端（噴油嘴 −、繼電器線圈 86）：in；驅動晶片的 DRAIN：out（0 V，開汲極）。
 * - 5 V 邏輯輸出：out，ref 到自己的 VCC，接到 ESP32 會被判定危險。
 */
import { at, type Vec3 } from '../math.ts';
import { on, type Param } from '../param.ts';
import { box, cyl, decor, type Shape } from '../shapes.ts';
import { faces, type Field, type Pin, type PartType } from '../types.ts';
import { cell } from '../thermal.ts';

const { b, c, d } = on('2026-12-12');

// ── 來源
const BM = 'https://www.bosch-motorsport.com/media/catalog_content/downloads_catalog/pdf_catalog';
export const SRC = {
  varta: 'VARTA 574 402 075（E38）規格書（https://static.rapidonline.com/pdf/08-0872_v1.pdf ，產品頁 https://www.varta-automotive.com/products/product/574402075k262 ）',
  midi: 'Littelfuse MIDI 498 系列技術資料 2008（https://static.mercateo.com/39/6996b3ad28464d939bc17e037ed63c99/pdf/498-series_eng_tds.pdf ；系列頁 https://www.littelfuse.com/products/fuses/automotive-passenger-car/high-current-fuses/498.aspx ）',
  atof: 'Littelfuse ATOF 287 系列規格書 Revised 08/18/2022（https://www.mouser.com/catalog/specsheets/littelfuse_littelfuse_atof_datasheet.pdf ，同文副本 https://static.chipdip.ru/lib/614/DOC034614307.pdf ）',
  cb: 'Panasonic CB 繼電器規格書 ASCTB220E 201203-T（https://industry.panasonic.com/ac/cdn/e/control/relay/vehicle/catalog/discon2012e_cb.pdf ）',
  vnld: 'ST VNLD5090-E 規格書 DS9044 Rev 6, September 2021（https://www.st.com/resource/en/datasheet/vnld5090-e.pdf ）',
  act: 'TI SN74ACT125 規格書 SLVSKF7, November 2025（https://www.ti.com/lit/ds/symlink/sn74act125.pdf ）',
  tps: 'TI TPS7B69xx-Q1 規格書 SLVSCJ8B, revised January 2015（https://www.ti.com/lit/gpn/TPS7B69-Q1 ）',
  ev14: `Bosch Motorsport Injection Valve EV 14 規格書 49225227, 27 Jan 2026（${BM}/data_sheet_67797771_injection_valve_ev_14.pdf ）`,
  p65: `Bosch Motorsport Ignition Coil P65-TWG 規格書 50565899, 27 Jan 2026（${BM}/data_sheet_68516619_ignition_coil_p65-twg.pdf ）`,
  etb: `Bosch Motorsport Electronic Throttle Body 規格書 51017995, 27 Jan 2026（${BM}/data_sheet_68749835_electronic_throttle_body.pdf ）`,
  fp: `Bosch Motorsport Fuel Pump FP 165-E 規格書 255060235, 13 Apr 2026（${BM}/data_sheet_256893067_fuel_pump_fp_165-e.pdf ）`,
  haP2: 'Bosch Motorsport Hall-Effect Speed Sensor HA-P2 規格書 2781887627 V2, 08 Feb 2018（https://www.bosch-motorsport-shop.com.au/assets/files/0232103111_Hall_Effect_Speed_sensor_DE.pdf ）',
  haP: 'Bosch Motorsport Hall-Effect Speed Sensor HA-P 規格書 2781851403 V3, 08 Feb 2018（https://cdn.shopify.com/s/files/1/0057/7712/9587/files/Hall-Effect_Speed_Sensor_HA-P_Datasheet_51_en_2781851403.pdf ）',
  starter: 'Saab 900 1994 維修手冊技術資料：起動馬達（4 缸）Bosch DW 12V 0 001 108 151（https://saabwisonline.com/900/1994/3-electrical-system/starting-system/technical-data/starter-motor-4-cylinderengine ）',
  um: 'Ultra Motion Servo Cylinder A-Series Quick Spec Sheet 2021（https://ultramotion.com/servo_cylinder/A-Series_Quick_Spec_Sheet_-_2021.pdf ）',
  esp: 'Espressif ESP32 Series Datasheet v5.3（https://documentation.espressif.com/esp32_datasheet_en.pdf ）',
} as const;

// ── 共用
type Plain = { name: string; label?: string; role: string; min?: number; max?: number; volts?: number; typical?: number; needs?: boolean; ref?: string; why?: string; color?: string };
const RED = '#c8322b', BLACK = '#1c1f1e';
/** 一排腳位，沿 pos(i) 排開 */
const row = (pins: Plain[], pos: (i: number) => Vec3, dir: Vec3) => pins.map((q, i) => ({ ...q, pos: pos(i), dir }) as Pin);
/**
 * 長方體零件，底面在 z = 0；腳位排在頂面、朝上（同現有電路板的做法）。
 * 保險絲與繼電器實際是插在保險絲盒的座上、線從座底出來；這裡把接點畫在頂面，代表座的出線點，
 * 3D 走線才能從零件上方繞過去，不會鑽進隔壁零件。
 */
function block(size: Vec3, look: string, pins: Plain[], extra: Shape[] = []) {
  const [x, , z] = size, n = pins.length, pitch = Math.min(0.006, (x * 0.8) / Math.max(1, n));
  return {
    shapes: [box(size, look, [0, 0, z / 2]), ...extra],
    frames: faces(size, [0, 0, z / 2]), mate: at(0, 0, 0),
    pins: row(pins, (i) => [(i - (n - 1) / 2) * pitch, 0, z], [0, 0, 1]),
  };
}
/** 傳遞電源：supply 進、source 出（電壓用 12 V 標稱往下游傳） */
const passIn = (name: string, label: string, max = 32): Plain => ({ name, label, role: 'supply', min: 6, max });
const passOut = (name: string, label: string): Plain => ({ name, label, role: 'source', volts: 12, typical: 12, needs: true, color: RED });
const noLoad = c('自身耗電', 0, 'A', '只是導體或觸點，本身不耗電；繼電器線圈電流另列 coilCurrent');

// ── 保險絲
/** ATOF 287 系列：額定電流 → 典型壓降（mV）與測試線截面積（mm²），規格書 Ratings 表 */
export const ATOF_TABLE: Record<number, [number, number]> = { 5: [128, 0.5], 7.5: [116, 0.75], 10: [109, 1], 15: [102, 1.5], 20: [98, 2.5], 25: [92, 2.5], 30: [84, 4], 40: [96, 6] };
function atof(rating: number): PartType {
  const [mv, mm2] = ATOF_TABLE[rating];
  return {
    name: `插片保險絲 ${rating} A`, group: '電源', model: `Littelfuse ATOF ${rating === 7.5 ? '028707.5' : `0287${String(rating).padStart(3, '0')}`}`, desc: `ATO 尺寸、32 V、快斷型。保護 ${rating} A 以下的迴路，線徑要大於規格書的測試線 ${mm2} mm²。`,
    limits: '只做連通與額定檢查，不模擬熔斷；端子溫度上限、高溫降額要照規格書 ISO 8820-3 曲線另算。', design: {}, price: null,
    spec: {
      rating: b('額定電流', rating, 'A', SRC.atof, { critical: true }), volts: b('額定電壓', 32, 'V', SRC.atof), interrupt: b('遮斷容量（32 V DC）', 1000, 'A', SRC.atof),
      drop: b('額定電流下典型壓降', mv / 1000, 'V', SRC.atof, { note: `測試線 ${mm2} mm²` }), testWire: b('規格書測試線截面積', mm2, 'mm²', SRC.atof),
      open135: b('135% 電流最長熔斷時間', 600, 's', SRC.atof, { note: '3–40 A：0.75–600 s' }), open200min: b('200% 電流最短熔斷時間', 0.15, 's', SRC.atof, { note: '3–40 A：0.15–5 s' }), open200max: b('200% 電流最長熔斷時間', 5, 's', SRC.atof),
      mass: b('重量', 0.0014, 'kg', SRC.atof), current: noLoad,
    },
    build: () => block([0.019, 0.005, 0.0185], 'orange', [passIn('IN', '電源側'), passOut('OUT', '負載側')]),
  };
}
function midi(rating: number): PartType {
  return {
    name: `螺栓式保險絲 ${rating} A`, group: '電源', model: `Littelfuse 0498${String(rating).padStart(3, '0')}`, desc: `MIDI 尺寸、32 V、慢斷型，裝在電瓶正極附近保護大電流主線。`,
    limits: '只做連通與額定檢查，不模擬熔斷；時間電流表見規格書（30–125 A 與 150–200 A 兩欄）。', design: {}, price: null,
    spec: { rating: b('額定電流', rating, 'A', SRC.midi, { critical: true }), volts: b('額定電壓', 32, 'V', SRC.midi), interrupt: b('遮斷容量（32 V DC）', 1000, 'A', SRC.midi), mass: d('重量', 0.012, 'kg'), current: noLoad },
    build: () => block([0.041, 0.016, 0.012], 'white', [passIn('IN', '電瓶側'), passOut('OUT', '負載側')]),
  };
}

// ── 繼電器（ISO 腳位：30 觸點電源、87 觸點輸出、85 線圈＋、86 線圈−）
function relay(high: boolean): PartType {
  const ohm = high ? 80 : 103, amps = high ? 0.15 : 0.117, watt = high ? 1.8 : 1.4, cap = high ? 70 : 40;
  return {
    name: high ? '繼電器 70 A（大電流）' : '繼電器 40 A', group: '電源', model: `Panasonic ${high ? 'CB1aH-12V' : 'CB1a-12V'}`,
    desc: `Mini-ISO 插座、1 Form A。線圈 ${ohm} Ω，由低邊驅動晶片拉 86 到地就吸合；觸點 ${cap} A（14 V DC、20 °C）。`,
    limits: '線圈沒有內建二極體（CB1a 標準型），反電動勢由低邊驅動晶片的 41 V 鉗位吸收。原廠產品表已列在停產區，量產前要確認供貨或改同腳位的 Mini-ISO 繼電器。接線檢查把觸點當成一直導通。',
    design: {}, price: null,
    spec: {
      contact: b('觸點額定開關電流（14 V DC、20 °C）', cap, 'A', SRC.cb, { critical: true }), ...(high ? { contactHot: b('觸點額定開關電流（14 V DC、85 °C）', 50, 'A', SRC.cb) } : { carry: b('最大連續通電電流（85 °C）', 40, 'A', SRC.cb) }),
      coilOhm: b('線圈電阻（20 °C）', ohm, 'Ω', SRC.cb, { tol: { rel: 0.1 } }), coilCurrent: b('線圈電流（12 V）', amps, 'A', SRC.cb), coilPower: b('線圈功率', watt, 'W', SRC.cb),
      pickUp: b('吸合電壓上限', 7, 'V', SRC.cb, { critical: true, note: '表上印「3 to 7 V DC」' }), dropOut: b('釋放電壓下限', 1.2, 'V', SRC.cb, { note: '表上印「1.2 to 4.2 V DC」' }), usableMax: b('線圈可用電壓上限', 16, 'V', SRC.cb),
      operate: b('動作時間上限', 0.015, 's', SRC.cb), release: b('釋放時間上限', 0.015, 's', SRC.cb, { note: '不含二極體' }), contactOhm: b('觸點電阻（初始典型）', 0.002, 'Ω', SRC.cb),
      mass: b('重量', 0.033, 'kg', SRC.cb), current: noLoad,
    },
    build: () => block([0.026, 0.022, 0.025], 'black', [
      passIn('30', '30 觸點電源'), passOut('87', '87 觸點輸出'), { name: '85', label: '85 線圈＋', role: 'supply', min: 7, max: 16 }, { name: '86', label: '86 線圈−（接低邊驅動）', role: 'in' },
    ]),
  };
}

// ── 邏輯與驅動晶片（裝在自製控制板上，所以外形是晶片加一小塊板）
const chipBoard = (x: number, y: number) => [decor(box([x * 0.6, y * 0.3, 0.0015], 'chip', [0, y * 0.3, 0.0016 + 0.00075]))];
const VNLD_NOTE = 'IN 腳同時是晶片電源，要 4.5–5.5 V 才能導通（規格書電氣特性條件），所以 ESP32 3.3 V 不能直接推，要經過 5 V 緩衝器。';

export const AUTOMOTIVE: Record<string, PartType> = {
  // ── 電源
  vartaE38: {
    name: '汽車電瓶 12 V 74 Ah', group: '電源', model: 'VARTA E38（574 402 075）', device: 'battery', desc: '起動用鉛酸電瓶，冷起動電流 750 A（EN）。',
    limits: '電壓不會隨電量下降；內阻用冷起動電流反推（D）；沒有發電機充電。', design: {}, price: null,
    spec: {
      voltage: b('標稱電壓', 12, 'V', SRC.varta, { tol: { range: [11.8, 12.8] }, critical: true, note: '公差範圍是 D 級假設：鉛酸電瓶靜置開路約 11.8（放完）到 12.8 V（充飽）' }),
      full: d('充飽開路電壓', 12.7, 'V', { note: '原廠規格書沒寫，鉛酸常見值' }),
      resistance: d('內阻（含端子）', 0.006, 'Ω', { tol: { range: [0.004, 0.009] }, critical: true, note: '用冷起動電流反推：EN 50342-1 一般引述的判定是 −18 °C、放 750 A 10 秒後 ≥ 7.5 V，(12.0 − 7.5) ÷ 750 ≈ 6 mΩ；標準原文未取得' }),
      capacity: b('容量', 74, 'Ah', SRC.varta), cca: b('冷起動電流（EN）', 750, 'A', SRC.varta, { critical: true }), usable: d('可用電量比例', 0.5, '', { note: '起動電瓶不宜深放電' }),
      maxCurrent: c('最大放電電流', 750, 'A', `取冷起動電流（EN），${SRC.varta}`), mass: b('重量（含電解液）', 17.11, 'kg', SRC.varta, { tol: { rel: 0.03 } }),
      ...cell({ mass: 17.11, rth: 0.5, tmax: 60, spec: 900 }),
    },
    build: ({ s }) => ({
      shapes: [box([0.278, 0.175, 0.175], 'black', [0, 0, 0.0875]), decor(box([0.012, 0.012, 0.008], 'red', [0.115, 0.06, 0.179])), decor(box([0.012, 0.012, 0.008], 'steel', [0.115, -0.06, 0.179]))],
      frames: faces([0.278, 0.175, 0.175], [0, 0, 0.0875]), mate: at(0, 0, 0),
      pins: [
        { name: '+', role: 'source', volts: s.full, typical: s.voltage, needs: false, color: RED, pos: [0.115, 0.06, 0.183], dir: [0, 0, 1] },
        { name: '-', label: '−', role: 'gnd', color: BLACK, pos: [0.115, -0.06, 0.183], dir: [0, 0, 1] },
      ],
    }),
  },
  midi125: midi(125), midi60: midi(60),
  atof5: atof(5), atof10: atof(10), atof15: atof(15), atof20: atof(20), atof30: atof(30), atof40: atof(40),
  relay40: relay(false), relay70: relay(true),

  tps5v: {
    name: '感測器 5 V 穩壓', group: '電源', model: 'TI TPS7B6950-Q1', device: 'regulator', desc: '車規低壓降穩壓器，給節氣門位置感測器與霍爾感測器的 5 V 參考電源；輸入可到 40 V。',
    limits: '線性穩壓，轉換效率 ≈ 輸出電壓 ÷ 輸入電壓；只給感測器用，不要接負載。', design: {}, price: null,
    spec: {
      out: b('輸出電壓', 5, 'V', SRC.tps, { tol: { rel: 0.03 } }), maxCurrent: b('輸出電流上限', 0.15, 'A', SRC.tps, { critical: true }), minIn: c('最低輸入電壓', 5.8, 'V', `輸出 5 V ＋ 最大壓降 800 mV（100 mA），${SRC.tps}`, { note: '典型壓降只有 450 mV，但要保證就得用最大值；規格書保證 ±2% 精度要 6.5 V 以上' }),
      maxIn: b('最高輸入電壓', 40, 'V', SRC.tps), efficiency: c('轉換效率', 5 / 13.5, '', '線性穩壓：5 V ÷ 13.5 V（行車電壓）'), quiescent: b('靜態電流（典型）', 15e-6, 'A', SRC.tps), mass: d('重量（含 SOT-223 與載板）', 0.002, 'kg'),
    },
    build: ({ s }) => block([0.015, 0.012, 0.003], 'pcb', [
      { name: 'VIN', role: 'supply', min: s.minIn, max: s.maxIn, color: RED }, { name: 'GND', role: 'gnd', color: BLACK }, { name: 'VOUT', label: '5 V 感測器電源', role: 'source', volts: s.out, typical: s.out, needs: true },
    ], chipBoard(0.015, 0.012)),
  },

  // ── 邏輯與驅動
  act125: {
    name: '5 V 緩衝器（4 路）', group: '控制與感測', model: 'TI SN74ACT125', desc: '把 ESP32 的 3.3 V 輸出轉成 5 V、每路可推 24 mA。給低邊驅動晶片的 IN、點火線圈觸發、致動器的脈寬輸入用。',
    limits: '輸入門檻 2.0 V（TTL），3.3 V 推得動。OE 在板上接地（常開）；每個輸入要有 10 kΩ 下拉，ESP32 開機或重置時輸出才會是低電位。', design: {}, price: null,
    spec: {
      vccMin: b('VCC 最低', 4.5, 'V', SRC.act), vccMax: b('VCC 最高', 5.5, 'V', SRC.act), vih: b('輸入高電位門檻', 2, 'V', SRC.act, { critical: true }), ioh: b('建議最大輸出電流', 0.024, 'A', SRC.act, { critical: true }),
      voh: b('輸出高電位（−24 mA、VCC 4.5 V）', 3.7, 'V', SRC.act), ioMax: b('輸出電流絕對最大', 0.05, 'A', SRC.act), current: d('靜態耗電', 0.001, 'A'), mass: d('重量（含載板）', 0.001, 'kg'),
    },
    build: ({ s }) => block([0.012, 0.01, 0.003], 'pcb', [
      { name: 'VCC', role: 'supply', min: s.vccMin, max: s.vccMax, color: RED }, { name: 'GND', role: 'gnd', color: BLACK },
      ...[1, 2, 3, 4].flatMap((i): Plain[] => [{ name: `A${i}`, label: `A${i} 輸入（3.3 V）`, role: 'in' }, { name: `Y${i}`, label: `Y${i} 輸出（5 V）`, role: 'out', ref: 'VCC' }]),
    ], chipBoard(0.012, 0.01)),
  },
  vnld5090: {
    name: '低邊驅動晶片（2 路）', group: '控制與感測', model: 'ST VNLD5090-E', desc: '車規低邊開關，每路 90 mΩ、限流 13–25 A、41 V 鉗位、過熱自動關斷。推噴油嘴、繼電器線圈。',
    limits: VNLD_NOTE + 'STATUS 診斷腳沒有接；Octopart 標示這顆已停產，量產前要確認或改 VNL5090S5-E 兩顆。', design: {}, price: null,
    spec: {
      ron: b('導通電阻（25 °C 最大值）', 0.09, 'Ω', SRC.vnld, { note: '首頁表格的最大值；典型約 46 mΩ' }), ronHot: b('導通電阻上限（150 °C）', 0.18, 'Ω', SRC.vnld, { critical: true }), clamp: b('汲極鉗位電壓', 41, 'V', SRC.vnld),
      ilimMin: b('短路限流（最小）', 13, 'A', SRC.vnld), ilimMax: b('短路限流（最大）', 25, 'A', SRC.vnld), inMin: b('IN 工作電壓下限', 4.5, 'V', SRC.vnld, { critical: true }), inMax: b('IN 工作電壓上限', 5.5, 'V', SRC.vnld),
      inCurrent: b('IN 腳耗電（導通，最大）', 65e-6, 'A', SRC.vnld), rth: b('熱阻：晶片到空氣（SO-8）', 108, 'K/W', SRC.vnld, { critical: true }), tshut: b('過熱關斷（最小）', 150, '°C', SRC.vnld),
      eas: b('單次雪崩能量', 0.05, 'J', SRC.vnld), mass: d('重量（含載板）', 0.001, 'kg'),
    },
    build: () => block([0.012, 0.01, 0.003], 'pcb', [
      { name: 'IN1', label: 'IN1（5 V）', role: 'in' }, { name: 'IN2', label: 'IN2（5 V）', role: 'in' },
      { name: 'DRAIN1', label: 'DRAIN1 接負載−', role: 'out', volts: 0 }, { name: 'DRAIN2', label: 'DRAIN2 接負載−', role: 'out', volts: 0 }, { name: 'SOURCE', label: 'SOURCE 接地', role: 'gnd', color: BLACK },
    ], chipBoard(0.012, 0.01)),
  },
  adcFront: {
    name: '類比與脈衝調理板', group: '控制與感測', model: '自製 PCB（電阻分壓、RC 濾波、上拉）', desc: '把 0–5 V 感測器電壓、電瓶電壓分壓到 ESP32 能讀的範圍，並給霍爾感測器的開集極輸出上拉到 3.3 V。',
    limits: '電阻值是設計值（下方可改），公差 1% 沒有計入；沒有鉗位二極體，靠分壓比讓 15 V 以下的短路不超過 3.6 V；24 V 跨接起動（ISO 16750-2）需要另加鉗位。',
    design: {
      tpsTop: { label: 'TPS 分壓上電阻', unit: '', value: 33000, min: 1000, max: 1e6 }, tpsBot: { label: 'TPS 分壓下電阻', unit: '', value: 10000, min: 1000, max: 1e6 },
      batTop: { label: '電瓶分壓上電阻', unit: '', value: 100000, min: 1000, max: 1e6 }, batBot: { label: '電瓶分壓下電阻', unit: '', value: 15000, min: 1000, max: 1e6 },
      pull: { label: '霍爾輸出上拉電阻', unit: '', value: 1000, min: 470, max: 100000 }, cap: { label: '濾波電容（nF）', unit: '', value: 100, min: 1, max: 10000 },
    } satisfies Record<string, Field>,
    spec: {
      gpioMax: b('ESP32 腳位絕對最大電壓', 3.6, 'V', SRC.esp + ' 表 5-1', { critical: true }), adcGood: b('ADC 準確範圍上限（11 dB 衰減）', 2.45, 'V', SRC.esp + ' 表 4-3 附註：讀值超過 3000（約 2450 mV）準確度變差', { critical: true }),
      vih: c('ESP32 輸入高電位門檻', 0.75 * 3.3, 'V', `0.75 × VDD，${SRC.esp} 表 5-3`), vil: c('ESP32 輸入低電位門檻', 0.25 * 3.3, 'V', `0.25 × VDD，${SRC.esp} 表 5-3`),
      sensorMax: b('感測器電源最高（5 V ＋ 3%）', 5.15, 'V', SRC.tps), mass: d('重量', 0.01, 'kg'),
    },
    build: ({ d: p, s }) => block([0.05, 0.03, 0.006], 'pcb', [
      { name: '3V3', label: '3V3（接 ESP32）', role: 'supply', min: 3, max: 3.6 }, { name: 'GND', role: 'gnd', color: BLACK },
      { name: 'TPS1_IN', label: 'TPS1 感測器端', role: 'in' }, { name: 'TPS1', label: `TPS1 到 ESP32（×${(p.tpsBot / (p.tpsTop + p.tpsBot)).toFixed(3)}）`, role: 'out', volts: s.sensorMax * (p.tpsBot / (p.tpsTop + p.tpsBot)) },
      { name: 'TPS2_IN', label: 'TPS2 感測器端', role: 'in' }, { name: 'TPS2', label: 'TPS2 到 ESP32', role: 'out', volts: s.sensorMax * (p.tpsBot / (p.tpsTop + p.tpsBot)) },
      { name: 'VBAT_IN', label: '電瓶電壓量測端', role: 'supply', min: 0, max: 3.6 * (p.batTop + p.batBot) / p.batBot }, { name: 'VBAT', label: '電瓶電壓到 ESP32', role: 'out', volts: 16 * (p.batBot / (p.batTop + p.batBot)) },
      { name: 'CKP_IN', label: '曲軸感測器訊號', role: 'in' }, { name: 'CKP', label: '曲軸脈衝到 ESP32（上拉 3.3 V）', role: 'out', volts: 3.3 },
      { name: 'CMP_IN', label: '凸輪感測器訊號', role: 'in' }, { name: 'CMP', label: '凸輪脈衝到 ESP32（上拉 3.3 V）', role: 'out', volts: 3.3 },
    ], chipBoard(0.05, 0.03)),
  },

  // ── 引擎上的電氣零件
  ev14: {
    name: '噴油嘴', group: '引擎與傳動', model: 'Bosch EV 14（0 280 158 038，237 g/min）', desc: '高阻抗 12 Ω、上方進油，3 bar 時 237 g/min（正庚烷）。由低邊驅動晶片拉低接地就噴油。',
    limits: '流量是正庚烷，換成汽油要再校正；開閥延遲（dead time）原廠沒給，量產要實測對電壓的表。', design: {}, price: null,
    spec: {
      flow: b('流量（3 bar、正庚烷）', 237 / 60, 'g/s', SRC.ev14, { critical: true, note: '237 g/min' }), ohm: c('線圈電阻', 12, 'Ω', SRC.ev14, { tol: { rel: 0.05 }, critical: true, note: '規格書對 0 280 158 038 寫「See variations」，12 Ω 是同系列高阻抗版的值；公差是假設' }),
      vMin: b('工作電壓下限', 6, 'V', SRC.ev14), vMax: b('工作電壓上限', 16.5, 'V', SRC.ev14), pressure: b('系統壓力上限', 5, 'bar', SRC.ev14),
      current: c('導通電流（14 V）', 14 / 12, 'A', '14 V ÷ 線圈電阻 12 Ω（飽和驅動）'), deadTime: d('開閥延遲（14 V）', 0.0009, 's', { tol: { rel: 0.3 }, note: 'EV14 常見量級，原廠表要另外索取' }), mass: b('重量', 0.03, 'kg', SRC.ev14),
    },
    build: () => ({
      shapes: [cyl(0.0085, 0.0487, 'black', [0, 0, 0.02435]), decor(box([0.012, 0.016, 0.012], 'black', [0.008, 0, 0.04]))],
      frames: { top: { label: '進油端', ...at(0, 0, 0.0487) }, tip: { label: '噴嘴', ...at(0, 0, 0) } }, mate: at(0, 0, 0),
      pins: row([{ name: '+', label: '＋（12 V）', role: 'supply', min: 6, max: 16.5, color: RED }, { name: '-', label: '−（接低邊驅動）', role: 'in' }], (i) => [0.014, (i - 0.5) * 0.004, 0.04], [1, 0, 0]),
    }),
  },
  p65twg: {
    name: '點火線圈（內建功率晶體）', group: '引擎與傳動', model: 'Bosch P65-TWG（F02U.V02.429-01）', desc: '單缸獨立點火、內建功率晶體。觸發腳要 10–20 mA 的 5 V 電流輸出：高電位充磁、放開就跳火。',
    limits: '觸發腳的輸入電壓降原廠沒給，串聯電阻值要實測；充磁時間表規格書有，這裡只留 14 V 一個代表值（D）。', design: {}, price: null,
    spec: {
      primary: b('一次側電流上限', 7, 'A', SRC.p65, { critical: true }), energy: b('點火能量', 0.065, 'J', SRC.p65), kv: b('最高二次電壓', 33, 'kV', SRC.p65), maxRpm: b('最高轉速（縮短充磁）', 10000, 'rpm', SRC.p65),
      trigMin: b('觸發電流下限', 0.01, 'A', SRC.p65, { critical: true, note: '規格書：ECU 點火驅動要有 10 to 20 mA 電流輸出' }), trigMax: b('觸發電流上限', 0.02, 'A', SRC.p65),
      dwell: d('充磁時間（14 V、7 A）', 0.0035, 's', { tol: { rel: 0.3 }, note: '規格書 dwell 表抽出的文字欄位錯位，暫用假設；量產要對照原表' }), vMax: b('電瓶電壓上限（充磁表）', 24, 'V', SRC.p65), mass: b('重量', 0.21, 'kg', SRC.p65),
    },
    build: () => ({
      shapes: [box([0.03, 0.03, 0.083], 'black', [0, 0, 0.0415]), decor(box([0.02, 0.014, 0.012], 'black', [0.02, 0, 0.07]))],
      frames: { top: { label: '接頭端', ...at(0, 0, 0.083) }, plug: { label: '火星塞端', ...at(0, 0, 0) } }, mate: at(0, 0, 0),
      pins: row([{ name: 'IGT', label: '1 觸發（5 V 電流輸出）', role: 'in' }, { name: 'GND', label: '2 ECU 地', role: 'gnd', color: BLACK }, { name: 'BAT', label: '3 電瓶 12 V', role: 'supply', min: 6, max: 24, color: RED }], (i) => [0.03, (i - 1) * 0.004, 0.07], [1, 0, 0]),
    }),
  },
  etb60: {
    name: '電子節氣門 60 mm', group: '引擎與傳動', model: 'Bosch Electronic Throttle Body（0 280 750 151）', desc: '直流馬達加回復彈簧，斷電時停在怠速預設開度。兩組互為備援的位置感測器：一組 0→5 V、一組 5→0 V。',
    limits: '馬達電阻、電感、彈簧扭力原廠規格書沒給（D）；只給 H 橋輸出上限 10 A。', design: {}, price: null,
    spec: {
      vMin: b('供電下限', 6, 'V', SRC.etb), vMax: b('供電上限', 16, 'V', SRC.etb), sensorV: b('感測器電源', 5, 'V', SRC.etb, { tol: { range: [4.8, 5.2] } }),
      stallCurrent: b('驅動電流上限', 10, 'A', SRC.etb, { critical: true, note: '規格書：Max. allowed generator current < 10.0 A' }), span: b('感測器角度範圍', 90, '°', SRC.etb, { note: '輸出 I：0–5 V 對 0–90°；輸出 II：5–0 V' }),
      bore: b('口徑', 0.06, 'm', SRC.etb), mass: d('重量', 1.2, 'kg', { tol: { rel: 0.3 } }), current: d('感測器耗電（兩組）', 0.02, 'A'),
    },
    build: () => ({
      shapes: [box([0.09, 0.11, 0.06], 'alu', [0, 0, 0.03]), decor(cyl(0.03, 0.061, 'black', [0, 0, 0.0305]))],
      frames: { ...faces([0.09, 0.11, 0.06], [0, 0, 0.03]) }, mate: at(0, 0, 0),
      pins: row([
        { name: 'M+', label: '馬達＋', role: 'motor' }, { name: 'M-', label: '馬達−', role: 'motor' }, { name: '5V', label: '感測器 5 V', role: 'supply', min: 4.8, max: 5.2 }, { name: 'GND', label: '感測器地', role: 'gnd', color: BLACK },
        { name: 'TPS1', label: '位置 I（0→5 V）', role: 'out', ref: '5V' }, { name: 'TPS2', label: '位置 II（5→0 V）', role: 'out', ref: '5V' },
      ], (i) => [0.045, (i - 2.5) * 0.008, 0.03], [1, 0, 0]),
    }),
  },
  fp165e: {
    name: '電動油泵', group: '引擎與傳動', model: 'Bosch FP 165-E（F.02U.V03.137-01）', desc: '油箱外裝的滾子泵，5 bar 時 165 l/h，電流小於 14 A。由油泵繼電器供電。',
    limits: '起動湧浪電流原廠沒給；不模擬油壓。', design: {}, price: null,
    spec: {
      current: b('工作電流上限（5 bar、22 °C）', 14, 'A', SRC.fp, { critical: true }), vMin: b('供電下限', 6, 'V', SRC.fp), vMax: b('供電上限', 15, 'V', SRC.fp), flow: b('流量（5 bar）', 165, 'l/h', SRC.fp), mass: b('重量', 0.7, 'kg', SRC.fp),
    },
    build: () => ({
      shapes: [cyl(0.03, 0.1626, 'silver', [0, 0, 0.0813])], frames: { end: { label: '出油端', ...at(0, 0, 0.1626) }, base: { label: '進油端', ...at(0, 0, 0) } }, mate: at(0, 0, 0),
      pins: row([{ name: '+', label: '＋（M4）', role: 'supply', min: 6, max: 15, color: RED }, { name: '-', label: '−（M5）', role: 'gnd', color: BLACK }], (i) => [0.03, (i - 0.5) * 0.01, 0.15], [1, 0, 0]),
    }),
  },
  haP2: {
    name: '曲軸位置感測器（霍爾）', group: '控制與感測', model: 'Bosch HA-P2（0 232 103 111）', desc: '讀 60-2 齒盤，開集極、低電位有效；輸出上拉到 3.3 V 就能直接進 ESP32，不需要 VR 整形晶片。',
    limits: '原廠註明不可單獨用於安全相關功能，要配合訊號合理性檢查（例如和凸輪訊號比對）。', design: {}, price: null,
    spec: {
      vMin: b('供電下限', 4.75, 'V', SRC.haP2), vMax: b('供電上限', 18, 'V', SRC.haP2), current: b('耗電', 0.01, 'A', SRC.haP2), fmax: b('最高頻率', 10000, 'Hz', SRC.haP2),
      vLow: b('低電位輸出', 0.4, 'V', SRC.haP2), pull: b('建議上拉電阻', 1000, 'Ω', SRC.haP2, { note: '規格書：Open collector for 1 kOhm' }), teeth: b('齒盤齒數', 58, '', SRC.haP2, { note: '60-2' }), gap: b('最大氣隙', 0.0025, 'm', SRC.haP2), mass: b('重量（不含線）', 0.012, 'kg', SRC.haP2),
    },
    build: () => ({
      shapes: [cyl(0.0075, 0.015, 'black', [0, 0, 0.0075]), decor(box([0.02, 0.012, 0.01], 'black', [0, 0, 0.02]))], frames: { tip: { label: '感測端', ...at(0, 0, 0) } }, mate: at(0, 0, 0),
      pins: row([{ name: 'SIG', label: '1 訊號（開集極）', role: 'out', volts: 0 }, { name: 'GND', label: '2 地', role: 'gnd', color: BLACK }, { name: 'US', label: '3 電源', role: 'supply', min: 4.75, max: 18, color: RED }], (i) => [0.01, (i - 1) * 0.004, 0.02], [1, 0, 0]),
    }),
  },
  haP: {
    name: '凸輪位置感測器（霍爾）', group: '控制與感測', model: 'Bosch HA-P（0 232 103 037）', desc: '讀凸輪軸上的齒，分辨壓縮與排氣行程；開集極、低電位有效。',
    limits: '原廠註明不可單獨用於安全相關功能。', design: {}, price: null,
    spec: {
      vMin: b('供電下限', 4.5, 'V', SRC.haP), vMax: b('供電上限', 24, 'V', SRC.haP), current: b('耗電', 0.01, 'A', SRC.haP), fmax: b('最高頻率', 10000, 'Hz', SRC.haP),
      vLow: b('低電位輸出', 0.4, 'V', SRC.haP), pull: b('建議上拉電阻', 1000, 'Ω', SRC.haP), mass: d('重量（不含線）', 0.07, 'kg', { note: '規格書欄位錯位，70 g 可能是重量，待對照' }),
    },
    build: () => ({
      shapes: [cyl(0.009, 0.024, 'steel', [0, 0, 0.012]), decor(box([0.022, 0.014, 0.012], 'black', [0, 0, 0.03]))], frames: { tip: { label: '感測端', ...at(0, 0, 0) } }, mate: at(0, 0, 0),
      pins: row([{ name: 'GND', label: '1 地', role: 'gnd', color: BLACK }, { name: 'SIG', label: '2 訊號（開集極）', role: 'out', volts: 0 }, { name: 'US', label: '3 電源', role: 'supply', min: 4.5, max: 24, color: RED }], (i) => [0.011, (i - 1) * 0.004, 0.03], [1, 0, 0]),
    }),
  },
  starterDW: {
    name: '起動馬達 1.4 kW', group: '引擎與傳動', model: 'Bosch DW 12V（0 001 108 151）', desc: '減速式起動馬達，小齒輪 9 齒對飛輪 135 齒（1:15）。30 端子直接接電瓶，50 端子是電磁開關，由起動繼電器供電。',
    limits: '原廠測試點 3 個；堵轉值與電磁開關電流沒有公開（D）。原本裝在 2.0–2.3 L 引擎，用在 2.5 L 偏小，量產要換對應的起動馬達。', design: {}, price: null,
    spec: {
      power: b('額定功率', 1400, 'W', SRC.starter), ratio: b('齒輪比（引擎：起動馬達）', 15, ':1', SRC.starter),
      i0: b('空轉電流（12 V）', 80, 'A', SRC.starter), w0: b('空轉轉速（12 V）', 3300, 'rpm', SRC.starter),
      v1: b('負載點 1 電壓', 9, 'V', SRC.starter), i1: b('負載點 1 電流', 295, 'A', SRC.starter, { critical: true }), w1: b('負載點 1 轉速', 1650, 'rpm', SRC.starter),
      v2: b('負載點 2 電壓', 7.5, 'V', SRC.starter), i2: b('負載點 2 電流', 510, 'A', SRC.starter, { critical: true }), w2: b('負載點 2 轉速', 910, 'rpm', SRC.starter),
      solMin: b('電磁開關最低吸合電壓', 7, 'V', SRC.starter, { critical: true }), solCurrent: d('電磁開關吸入電流', 35, 'A', { tol: { range: [20, 50] }, note: '原廠沒給；同級起動馬達常見量級，只在吸合的幾十毫秒' }),
      mass: d('重量', 3.5, 'kg', { tol: { rel: 0.3 } }), current: c('起動電流（負載點 1）', 295, 'A', '取原廠負載點 1，作為線材與壓降計算的代表值'),
    },
    build: () => ({
      shapes: [cyl(0.04, 0.16, 'steel', [0, 0, 0.08]), cyl(0.022, 0.09, 'silver', [0.05, 0, 0.11])], frames: { flange: { label: '安裝法蘭', ...at(0, 0, 0) } }, mate: at(0, 0, 0),
      pins: row([{ name: '30', label: '30 主電源（直接接電瓶）', role: 'supply', min: 6, max: 16, color: RED }, { name: '50', label: '50 電磁開關', role: 'supply', min: 7, max: 16 }, { name: 'GND', label: '外殼接地（引擎本體）', role: 'gnd', color: BLACK }], (i) => [0.072, (i - 1) * 0.012, 0.11], [1, 0, 0]),
    }),
  },
  servoCyl: {
    name: '線性伺服致動器', group: '馬達', model: 'Ultra Motion A2 Servo Cylinder', desc: '內建無刷馬達、驅動器與絕對位置感測；接受 1–2 ms 脈寬指令（和 RC 伺服相同）。推煞車踏板、離合器踏板、換檔桿。',
    limits: '推力 1200 N、速度 0.356 m/s、行程 197 mm 都是整個系列的「up to」最大值，不能同時成立（1200 N × 0.356 m/s ≈ 427 W），實際值依訂購的型號；電流原廠速查表沒有給（D），要向原廠索取或實測；行程與推力依實際訂購的型號。脈寬輸入的電壓門檻原廠表上沒寫，所以經過 5 V 緩衝器送訊號。', design: {}, price: null,
    spec: {
      force: b('連續推力', 1200, 'N', SRC.um, { critical: true }), peak: b('峰值推力', 2360, 'N', SRC.um), speed: b('最高速度', 0.356, 'm/s', SRC.um), stroke: b('最長行程', 0.197, 'm', SRC.um),
      vMin: b('供電下限', 8, 'V', SRC.um), vMax: b('供電上限', 36, 'V', SRC.um), peakCurrent: d('峰值電流（12 V）', 12, 'A', { tol: { range: [8, 20] }, critical: true, note: '原廠沒給；用峰值推力 × 0.1 m/s ÷ 12 V ÷ 效率 0.6 估計，再取整' }),
      current: d('保持電流（12 V）', 1.5, 'A'), mass: d('重量', 1.2, 'kg', { tol: { rel: 0.3 } }),
    },
    build: () => ({
      shapes: [cyl(0.022, 0.28, 'alu', [0, 0, 0.14]), decor(cyl(0.008, 0.06, 'silver', [0, 0, 0.31]))], frames: { rod: { label: '推桿端', ...at(0, 0, 0.34) }, base: { label: '尾端', ...at(0, 0, 0) } }, mate: at(0, 0, 0),
      pins: row([{ name: 'V+', label: '電源 12 V', role: 'supply', min: 8, max: 36, color: RED }, { name: 'GND', role: 'gnd', color: BLACK }, { name: 'PWM', label: '脈寬指令 1–2 ms', role: 'in' }], (i) => [0.022, (i - 1) * 0.005, 0.05], [1, 0, 0]),
    }),
  },
};

/** 起動馬達的直流模型（由原廠兩個負載點推算）：端電壓 = k·轉速 + 電流·內阻 */
export function starterModel(s: Record<string, number>) {
  // 兩式：v1 = k·w1 + i1·R、v2 = k·w2 + i2·R
  const det = s.w1 * s.i2 - s.w2 * s.i1;
  const k = (s.v1 * s.i2 - s.v2 * s.i1) / det, r = (s.w1 * s.v2 - s.w2 * s.v1) / det;
  return { k, r, stall: (v: number) => v / r };
}
export const STARTER_PARAMS = (s: Record<string, number>): Record<string, Param> => {
  const m = starterModel(s);
  return {
    k: c('起動馬達反電動勢常數', m.k, 'V/rpm', `由原廠負載點 9 V/295 A/1650 rpm 與 7.5 V/510 A/910 rpm 聯立，${SRC.starter}`),
    r: c('起動馬達等效內阻（含電刷）', m.r, 'Ω', `同上聯立；空轉點不在同一直線上（電刷壓降與磁飽和），只適用起動負載區`),
  };
};
