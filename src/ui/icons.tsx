/**
 * RobotBench 圖示：自己畫的 inline SVG，不依賴任何圖示套件。
 *
 * 規則（細節見 notes/uiux/plan.md 的「圖示系統」）
 * - 24 × 24 格線，內容留 2 px 邊（畫在 2–22 之間）。
 * - 線條為主：stroke 1.75、圓頭圓角、不填色；只有小圓點用實心。
 * - 顏色一律 currentColor，好壞與來源等級的顏色由 CSS 決定。
 * - 每個圖示都有中文標籤，當作 <title> 與 aria-label。
 */
import type { ReactNode, SVGProps } from 'react';
import { TYPES } from '../core/doc.ts';
import type { Grade } from '../core/param.ts';
import type { DeviceKind, Group } from '../core/types.ts';
import './icons.css';

export type IconSection = '分類' | '零件' | '加工' | '拖曳' | '工具' | '模式' | '判讀' | '來源等級' | '面板';
interface Def { label: string; section: IconSection; body: ReactNode }

/** 實心小圓點（螺絲孔、按鍵、標記） */
const dot = (cx: number, cy: number, r = 1) => <circle cx={cx} cy={cy} r={r} fill="currentColor" stroke="none" />;
const r2 = (v: number) => Math.round(v * 100) / 100;
/** 正齒輪外形：n 齒，齒頂半徑 ro、齒底半徑 ri */
function gearPath(cx: number, cy: number, ro: number, ri: number, n: number) {
  const step = (2 * Math.PI) / n, pts: string[] = [];
  const p = (a: number, r: number) => `${r2(cx + r * Math.cos(a))} ${r2(cy + r * Math.sin(a))}`;
  for (let i = 0; i < n; i++) {
    const a = i * step - Math.PI / 2;
    pts.push(p(a - step * 0.5, ri), p(a - step * 0.22, ri), p(a - step * 0.13, ro), p(a + step * 0.13, ro), p(a + step * 0.22, ri));
  }
  return `M${pts.join('L')}Z`;
}
/** 圓心 (cx, cy)、半徑 r、角度 deg（0° 朝右、順時針）上的點 */
const on = (cx: number, cy: number, r: number, deg: number) => [r2(cx + r * Math.cos((deg * Math.PI) / 180)), r2(cy + r * Math.sin((deg * Math.PI) / 180))] as const;
const spokes = (cx: number, cy: number, r0: number, r1: number, n: number, start = -90) => Array.from({ length: n }, (_, i) => { const a = start + (360 / n) * i, [x0, y0] = on(cx, cy, r0, a), [x1, y1] = on(cx, cy, r1, a); return `M${x0} ${y0}L${x1} ${y1}`; }).join('');
const servoBody = <><rect x="5" y="8" width="14" height="12" rx="1.5" /><path d="M5 10.5H3v3h2M19 10.5h2v3h-2" /><path d="M9 8V5.5" /></>;
const board = <rect x="3" y="5" width="18" height="14" rx="1.5" />;
const eye = 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z';
const [bx0, by0] = on(12, 12, 8, -30), [bx1, by1] = on(12, 12, 8, -60);
const [co0x, co0y] = on(12, 12, 10, -62), [co1x, co1y] = on(12, 12, 10, -28), [ci1x, ci1y] = on(12, 12, 6, -28), [ci0x, ci0y] = on(12, 12, 6, -62);

const DEFS = {
  // ── 零件庫分類
  catStructure: { label: '結構', section: '分類', body: <><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" /><path d="M4 7.5l8 4.5 8-4.5M12 12v9" /></> },
  catJoint: { label: '關節', section: '分類', body: <><rect x="10.5" y="3" width="3" height="18" rx="1.5" /><path d="M10.5 6H4.5v12h6M13.5 6h6v12h-6" />{dot(7.5, 9)}{dot(7.5, 15)}{dot(16.5, 9)}{dot(16.5, 15)}</> },
  catMotor: { label: '馬達', section: '分類', body: <><rect x="2.5" y="7" width="12" height="10" rx="2" /><path d="M14.5 9.5h2.5v5h-2.5M17 12h4.5M6.5 7v10" /></> },
  catEngine: { label: '引擎與傳動', section: '分類', body: <><path d={gearPath(9, 14, 6.5, 4.8, 8)} /><circle cx="9" cy="14" r="2" /><path d={gearPath(18, 6.5, 3.8, 2.6, 6)} /></> },
  catWheel: { label: '輪子', section: '分類', body: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5.5" />{dot(12, 12, 1.4)}</> },
  catPower: { label: '電源', section: '分類', body: <><rect x="2.5" y="7" width="17" height="10" rx="2" /><path d="M21.5 10.5v3" /><path d="M12 8.5 9 12.5h3.5L10 15.5" /></> },
  catControl: { label: '控制與感測', section: '分類', body: <><rect x="7" y="7" width="10" height="10" rx="1.5" /><path d="M10 7V4M14 7V4M10 20v-3M14 20v-3M7 10H4M7 14H4M20 10h-3M20 14h-3" />{dot(10, 10, 0.9)}</> },
  catMine: { label: '我的零件', section: '分類', body: <path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" /> },

  // ── 結構件
  plate: { label: '板／方塊', section: '零件', body: <><path d="M3 10l9-4.5 9 4.5-9 4.5z" /><path d="M3 10v3.5l9 4.5 9-4.5V10M12 14.5V18" /></> },
  rod: { label: '圓棒／支柱', section: '零件', body: <><ellipse cx="12" cy="5" rx="3" ry="1.3" /><path d="M9 5v14a3 1.3 0 0 0 6 0V5" /></> },
  tube: { label: '圓管', section: '零件', body: <><ellipse cx="12" cy="5.5" rx="6" ry="2" /><ellipse cx="12" cy="5.5" rx="3.3" ry="1" /><path d="M6 5.5v13a6 2 0 0 0 12 0v-13" /></> },
  boxTube: { label: '方管', section: '零件', body: <><rect x="3" y="9" width="11" height="11" rx="0.5" /><rect x="5.6" y="11.6" width="5.8" height="5.8" /><path d="M3 9l6-6h11v11l-6 6M14 9l6-6" /></> },
  angle: { label: 'L 形角材', section: '零件', body: <path d="M4 4v16h16v-3.5H7.5V4z" /> },
  channel: { label: 'U 形支架', section: '零件', body: <path d="M4 5v15h16V5h-3.5v11.5h-9V5z" /> },
  poly: { label: '自由外形板', section: '零件', body: <><path d="M4 17 6 6l7 3 6-4 1 10-7 4z" />{dot(4, 17, 1.4)}{dot(6, 6, 1.4)}{dot(13, 9, 1.4)}{dot(19, 5, 1.4)}{dot(20, 15, 1.4)}{dot(13, 19, 1.4)}</> },
  ball: { label: '球／膠囊', section: '零件', body: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12a8.5 3.2 0 0 0 17 0" /></> },
  stl: { label: '匯入 STL', section: '零件', body: <><path d="M12 3 21 19H3z" /><path d="M7.5 11h9L12 19z" /></> },
  bearing: { label: '軸承', section: '零件', body: <><circle cx="12" cy="12" r="9.3" /><circle cx="12" cy="12" r="3.8" />{[0, 60, 120, 180, 240, 300].map((a) => { const [x, y] = on(12, 12, 6.55, a); return <circle key={a} cx={x} cy={y} r="1.35" />; })}</> },
  slider: { label: '滑軌', section: '零件', body: <><rect x="2.5" y="15.5" width="19" height="3.5" rx="1" /><rect x="8" y="9" width="8" height="6.5" rx="1.5" /><path d="M8 5H3m2-2L3 5l2 2M16 5h5m-2-2 2 2-2 2" /></> },
  ballJoint: { label: '球接頭', section: '零件', body: <><circle cx="12" cy="9" r="6.3" /><circle cx="12" cy="9" r="3" /><path d="M2.5 9h3.2M18.3 9h3.2M10 15v6h4v-6" /></> },
  dcmotor: { label: '減速馬達', section: '零件', body: <><rect x="2.5" y="7.5" width="11" height="9" rx="2" /><rect x="13.5" y="8.5" width="4" height="7" rx="1" /><path d="M17.5 12h4M6.5 7.5v9" /></> },
  pwmServo: { label: '伺服', section: '零件', body: <>{servoBody}<path d="M5 4.5h8" />{dot(9, 4.5, 1.2)}</> },
  busServo: { label: '匯流排伺服', section: '零件', body: <>{servoBody}<circle cx="9" cy="4.2" r="1.8" /><path d="M5 17H2.5M19 17h2.5" />{dot(2.5, 17, 1)}{dot(21.5, 17, 1)}</> },
  engine: { label: '引擎', section: '零件', body: <><path d="M7 9h3V6.5h4V9h2.5l2 2H21v5h-2.5l-2 2H9.5L7 15.5H4.5V12H7z" /><path d="M10.5 4.5h3M2.5 12v4" /></> },
  tank: { label: '油箱', section: '零件', body: <><path d="M5 8.5 8 5h8.5A1.5 1.5 0 0 1 18 6.5V20H5z" /><path d="M15 5V3h2v2" /><path d="M11.5 10.5s-2.2 2.4-2.2 3.8a2.2 2.2 0 0 0 4.4 0c0-1.4-2.2-3.8-2.2-3.8z" /></> },
  gear: { label: '齒輪', section: '零件', body: <><path d={gearPath(12, 12, 9.3, 7, 10)} /><circle cx="12" cy="12" r="2.6" /></> },
  pulley: { label: '皮帶與皮帶輪', section: '零件', body: <><circle cx="7" cy="12" r="4" /><circle cx="18" cy="12" r="2.8" /><path d="M7 8l11 1.2M7 16l11-1.2" />{dot(7, 12, 1.1)}{dot(18, 12, 0.9)}</> },
  clutch: { label: '離合器', section: '零件', body: <><rect x="7.5" y="4.5" width="3" height="15" rx="1" /><rect x="13.5" y="4.5" width="3" height="15" rx="1" /><path d="M2.5 12h5M16.5 12h5" /></> },
  gearbox: { label: '變速箱', section: '零件', body: <><path d="M6 6v12M12 6v12M18 6v6M6 12h12" />{dot(6, 5, 1.6)}{dot(12, 5, 1.6)}{dot(18, 5, 1.6)}{dot(6, 19, 1.6)}{dot(12, 19, 1.6)}</> },
  diff: { label: '差速器', section: '零件', body: <><path d={gearPath(12, 12, 7, 5.4, 12)} /><circle cx="12" cy="12" r="2.2" /><path d="M2.5 12h2.8M18.7 12h2.8" /></> },
  hub: { label: '輪轂與煞車', section: '零件', body: <><path d={`M${bx0} ${by0}A8 8 0 1 1 ${bx1} ${by1}`} /><circle cx="12" cy="12" r="2.6" /><path d={`M${co0x} ${co0y}A10 10 0 0 1 ${co1x} ${co1y}L${ci1x} ${ci1y}A6 6 0 0 0 ${ci0x} ${ci0y}Z`} />{[90, 162, 234].map((a) => { const [x, y] = on(12, 12, 5, a); return <g key={a}>{dot(x, y, 0.8)}</g>; })}</> },
  wheel: { label: '車輪', section: '零件', body: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="7.2" /><circle cx="12" cy="12" r="1.8" /><path d={spokes(12, 12, 1.8, 7.2, 6)} /></> },
  tyre: { label: '汽車輪胎', section: '零件', body: <><circle cx="12" cy="12" r="9.3" /><circle cx="12" cy="12" r="5.3" /><circle cx="12" cy="12" r="1.6" />{[-90, -18, 54, 126, 198].map((a) => { const [x, y] = on(12, 12, 3.5, a); return <g key={a}>{dot(x, y, 0.75)}</g>; })}</> },
  caster: { label: '萬向滾珠輪', section: '零件', body: <><path d="M4 5h16M7 5v5M17 5v5" /><circle cx="12" cy="14" r="5" /><path d="M9.5 12.5a3 3 0 0 1 2.5-1.5" /></> },
  stepper: { label: '步進馬達', section: '零件', body: <><rect x="3.5" y="3.5" width="17" height="17" rx="2.5" /><circle cx="12" cy="12" r="4.5" />{dot(12, 12, 1.3)}{dot(6.5, 6.5, 0.9)}{dot(17.5, 6.5, 0.9)}{dot(6.5, 17.5, 0.9)}{dot(17.5, 17.5, 0.9)}</> },
  bldc: { label: '無刷馬達', section: '零件', body: <><circle cx="12" cy="10" r="7.5" /><circle cx="12" cy="10" r="2.2" /><path d={spokes(12, 10, 3.8, 6, 6)} /><path d="M9 17.5v4M12 17.5v4M15 17.5v4" /></> },
  esc: { label: '電子調速器', section: '零件', body: <><rect x="6" y="5" width="12" height="14" rx="1.5" /><path d="M18 8.5h3.5M18 12h3.5M18 15.5h3.5M2.5 10H6M2.5 14H6M10 12.5l1.5-3 1 4 1.5-3" /></> },
  cylinder: { label: '氣壓／液壓缸', section: '零件', body: <><rect x="2.5" y="8" width="12" height="8" rx="1" /><path d="M10 8v8M14.5 12h7M5 8V5.5M12 8V5.5" />{dot(21.5, 12, 1.2)}</> },
  cable: { label: '線繩', section: '零件', body: <><circle cx="8" cy="7.5" r="4" />{dot(8, 7.5, 1)}<path d="M12 7.5V19M9.5 19h5v2.5h-5z" /></> },
  spring: { label: '彈簧', section: '零件', body: <path d="M12 2.5V5l5 1.5-10 3 10 3-10 3 10 3-5 1.5v2.5" /> },
  battery: { label: '電池', section: '零件', body: <><rect x="2.5" y="7" width="17" height="10" rx="2" /><path d="M21.5 10.5v3M6 12h3.5M7.75 10.25v3.5M13 12h3.5" /></> },
  cell: { label: '電芯', section: '零件', body: <><rect x="8" y="4.5" width="8" height="16.5" rx="2" /><path d="M10.5 4.5V3h3v1.5M8 8.5h8M12 12.5v3M10.5 14h3" /></> },
  regulator: { label: '降壓板', section: '零件', body: <>{board}<path d="M6.5 9h4.5v6h6.5M15 12.8l2.5 2.2-2.5 2.2" /></> },
  driver: { label: '馬達驅動板', section: '零件', body: <>{board}<path d="M15.5 9.2a3.6 3.6 0 1 0 1 3.3M16.8 7.8l-1.3 1.6 2 .6" /><path d="M3 9h2.5M3 15h2.5" /></> },
  esp32: { label: 'ESP32 控制板', section: '零件', body: <><rect x="4" y="7" width="16" height="14" rx="1.5" /><rect x="8" y="11" width="8" height="6.5" rx="1" /><path d="M6 7V3.5h3V6h3V3.5h3V6h3v1" /></> },
  shifter: { label: '電平轉換板', section: '零件', body: <>{board}<path d="M9 9v6m-2-2 2 2 2-2M15 15V9m-2 2 2-2 2 2" /></> },
  busAdapter: { label: '匯流排轉接板', section: '零件', body: <><rect x="2.5" y="6" width="8" height="12" rx="1.5" /><path d="M10.5 12H21" />{dot(14.5, 12, 1.6)}{dot(19, 12, 1.6)}{dot(6.5, 9.5, 0.9)}</> },
  imu: { label: '慣性感測器', section: '零件', body: <><path d="M12 13V4M12 13l7.5 4.3M12 13l-7.5 4.3M9.8 6.2 12 4l2.2 2.2M17.4 18.7l2.1-1.4-.6-2.5M5.1 14.8l-.6 2.5 2.1 1.4" /><circle cx="12" cy="13" r="1.6" /></> },
  sonar: { label: '超音波測距', section: '零件', body: <><rect x="2.5" y="10" width="19" height="10" rx="1.5" /><circle cx="7.5" cy="15" r="2.8" /><circle cx="16.5" cy="15" r="2.8" /><path d="M9.2 6.8a4.2 4.2 0 0 1 5.6 0M7 4.3a7.5 7.5 0 0 1 10 0" /></> },
  switch: { label: '接觸開關', section: '零件', body: <><rect x="4" y="12" width="16" height="7" rx="1.5" /><path d="M7.5 12 17.5 7.2M12 12V9.8" /><circle cx="18.7" cy="6.6" r="1.4" /></> },
  sensor: { label: '感測器', section: '零件', body: <>{dot(12, 12, 1.7)}<path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8" /></> },
  generic: { label: '零件', section: '零件', body: <><path d="M12 2.8l8 4.6v9.2l-8 4.6-8-4.6V7.4z" /><circle cx="12" cy="12" r="3" /></> },

  // ── 外形加工（features.ts）
  machined: { label: '加工板', section: '加工', body: <><path d="M3 10l9-4.5 9 4.5-9 4.5z" /><path d="M3 10v3.5l9 4.5 9-4.5V10" /><ellipse cx="12" cy="10" rx="2.2" ry="1.1" /></> },
  hole: { label: '鑽孔', section: '加工', body: <><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="12" cy="12" r="4" /><path d="M12 6v1.5M12 16.5V18M6 12h1.5M16.5 12H18" /></> },
  slot: { label: '長槽', section: '加工', body: <><rect x="3" y="3" width="18" height="18" rx="2" /><rect x="6" y="9.5" width="12" height="5" rx="2.5" /></> },
  pocket: { label: '凹槽', section: '加工', body: <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M7 7h10v6l-4 4H7z" strokeDasharray="2.2 1.8" /></> },
  fillet: { label: '圓角', section: '加工', body: <path d="M4 20V4h4v9a3 3 0 0 0 3 3h9v4z" /> },
  chamfer: { label: '倒角', section: '加工', body: <path d="M4 20V4h4v8l4 4h8v4z" /> },

  // ── 直接拖曳、數值輸入、吸附（plan.md 4.5）
  dragMove: { label: '拖曳移動', section: '拖曳', body: <><rect x="3" y="10" width="11" height="11" rx="1.5" /><path d="M17.5 2.5v9M13 7h9M15.8 4.2l1.7-1.7 1.7 1.7M15.8 9.8l1.7 1.7 1.7-1.7M15.2 5.3 13.5 7l1.7 1.7M19.8 5.3 21.5 7l-1.7 1.7" /></> },
  grab: { label: '可以拖', section: '拖曳', body: <path d="M8 12V5.5a1.5 1.5 0 0 1 3 0V11M11 10.5V4a1.5 1.5 0 0 1 3 0v6.5M14 10.5V5.5a1.5 1.5 0 0 1 3 0V12M17 11.5a1.5 1.5 0 0 1 3 0V15a6.5 6.5 0 0 1-6.5 6.5h-1.3a6 6 0 0 1-4.8-2.4L4.3 15a1.6 1.6 0 0 1 2.5-2L8 14.5" /> },
  grabbing: { label: '拖曳中', section: '拖曳', body: <path d="M7 12.5V11a2 2 0 0 1 4 0v.5M11 11a2 2 0 0 1 4 0v.5M15 11.5a2 2 0 0 1 4 0V15a6.5 6.5 0 0 1-6.5 6.5h-1A5.5 5.5 0 0 1 6 16v-3.5a1.5 1.5 0 0 1 3 0" /> },
  axisX: { label: '前後（x）', section: '拖曳', body: <><path d="M3 12h18M6 9l-3 3 3 3M18 9l3 3-3 3" />{dot(12, 12, 1.4)}</> },
  axisY: { label: '左右（y）', section: '拖曳', body: <><path d="M5 19 19 5M5 15v4h4M15 5h4v4" />{dot(12, 12, 1.4)}</> },
  axisZ: { label: '上下（z）', section: '拖曳', body: <><path d="M12 3v18M9 6l3-3 3 3M9 18l3 3 3-3" />{dot(12, 12, 1.4)}</> },
  plane: { label: '在平面上移動', section: '拖曳', body: <><path d="M3 16l5-7h13l-5 7z" />{dot(12, 12.5, 1.4)}</> },
  numeric: { label: '輸入數值', section: '拖曳', body: <><rect x="2.5" y="6" width="19" height="12" rx="2" /><path d="M6.5 10.2 8 9v6M11 9.5a1.6 1.6 0 0 1 3 .6c0 1.6-3 2.6-3 4.9h3.2M17.5 8.5v7" /></> },
  angleInput: { label: '輸入角度', section: '拖曳', body: <><path d="M4 20h16M4 20 15 5" /><path d="M11 20a7 7 0 0 0-2.7-5.5" />{dot(15, 5, 1.2)}</> },
  magnet: { label: '靠近吸住', section: '拖曳', body: <><path d="M5 4v8a7 7 0 0 0 14 0V4h-4.5v8a2.5 2.5 0 0 1-5 0V4z" /><path d="M5 8h4.5M14.5 8H19" /></> },
  magnetOff: { label: '不吸附', section: '拖曳', body: <><path d="M5 4v8a7 7 0 0 0 14 0V4h-4.5v8a2.5 2.5 0 0 1-5 0V4z" /><path d="M3 3l18 18" /></> },
  snapPreview: { label: '吸附預覽', section: '拖曳', body: <><rect x="5" y="3" width="14" height="7" rx="1" strokeDasharray="2.4 2" /><rect x="3" y="14" width="18" height="7" rx="1" /><path d="M5 16.5h14M12 10.5v2" /></> },
  detach: { label: '拉遠脫開', section: '拖曳', body: <path d="M9 15l-2 2a3.5 3.5 0 0 1-5-5l2-2M15 9l2-2a3.5 3.5 0 0 1 5 5l-2 2M10 3v2.5M3 10h2.5M14 21v-2.5M21 14h-2.5" /> },

  // ── 工具
  move: { label: '移動', section: '工具', body: <path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3" /> },
  rotate: { label: '旋轉', section: '工具', body: <><path d="M19.5 12A7.5 7.5 0 1 1 17.3 6.7" /><path d="M13.8 6.7h3.5V3.2" /></> },
  turnJoint: { label: '轉關節', section: '工具', body: <><circle cx="6" cy="18" r="2" /><path d="M8 18h13M7.4 16.6 17 7" /><path d="M16.94 16.85A11 11 0 0 0 14.67 11.23M14.37 13.71l.3-2.48 2.48.3" /></> },
  mate: { label: '貼合', section: '工具', body: <><rect x="4" y="3" width="16" height="5" rx="1" /><rect x="4" y="16" width="16" height="5" rx="1" /><path d="M12 9.5v4.5M9.5 11.5 12 14l2.5-2.5" /></> },
  boxSelect: { label: '框選', section: '工具', body: <><rect x="3" y="3" width="13" height="13" rx="1" strokeDasharray="2.6 2.4" /><path d="M13 13l7.5 2.8-3.2 1.4-1.4 3.2z" /></> },
  align: { label: '對齊', section: '工具', body: <><path d="M4 3v18" /><rect x="7" y="6" width="12" height="4" rx="1" /><rect x="7" y="14" width="7" height="4" rx="1" /></> },
  snap: { label: '格點吸附', section: '工具', body: <><path d="M3 8h18M3 16h18M8 3v18M16 3v18" strokeDasharray="1.5 2" />{dot(16, 8, 2)}</> },
  undo: { label: '復原', section: '工具', body: <path d="M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /> },
  redo: { label: '重做', section: '工具', body: <path d="M15 14l5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13" /> },
  copy: { label: '複製', section: '工具', body: <><rect x="8" y="8" width="13" height="13" rx="2" /><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" /></> },
  mirror: { label: '左右鏡射', section: '工具', body: <><path d="M12 3v18" strokeDasharray="2 2" /><path d="M9.5 6 3 17h6.5zM14.5 6 21 17h-6.5z" /></> },
  remove: { label: '刪除', section: '工具', body: <path d="M4 7h16M9.5 7V4.5h5V7M6 7l1 13h10l1-13M10 11v5.5M14 11v5.5" /> },
  hide: { label: '隱藏', section: '工具', body: <><path d={eye} /><circle cx="12" cy="12" r="3" /><path d="M4 20 20 4" /></> },
  show: { label: '顯示', section: '工具', body: <><path d={eye} /><circle cx="12" cy="12" r="3" /></> },
  isolate: { label: '只看這些', section: '工具', body: <><path d="M3 8V4.5A1.5 1.5 0 0 1 4.5 3H8M16 3h3.5A1.5 1.5 0 0 1 21 4.5V8M21 16v3.5a1.5 1.5 0 0 1-1.5 1.5H16M8 21H4.5A1.5 1.5 0 0 1 3 19.5V16" /><path d="M12 7.5l4 2.25v4.5L12 16.5l-4-2.25v-4.5z" /></> },
  fit: { label: '看全部', section: '工具', body: <path d="M4 4l5 5M20 4l-5 5M4 20l5-5M20 20l-5-5M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /> },
  search: { label: '搜尋', section: '工具', body: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.3 15.3 21 21" /></> },
  file: { label: '檔案', section: '工具', body: <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.2l2 2.5h8.8A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z" /> },
  exportFile: { label: '匯出', section: '工具', body: <path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M4 14v5.5h16V14" /> },
  importFile: { label: '匯入', section: '工具', body: <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M4 14v5.5h16V14" /> },
  run: { label: '執行', section: '工具', body: <path d="M7 4.5v15l12-7.5z" /> },
  stop: { label: '停止', section: '工具', body: <rect x="6" y="6" width="12" height="12" rx="1.5" /> },
  push: { label: '推一下', section: '工具', body: <><rect x="13" y="6" width="8" height="12" rx="1" /><path d="M3 12h7.5M8 9l3 3-3 3" /></> },
  add: { label: '新增', section: '工具', body: <path d="M12 5v14M5 12h14" /> },
  close: { label: '移除', section: '工具', body: <path d="M6 6l12 12M18 6 6 18" /> },
  rename: { label: '改名', section: '工具', body: <><path d="M14.5 5.5l4 4L8 20H4v-4z" /><path d="M12.5 7.5l4 4" /></> },
  group: { label: '群組', section: '工具', body: <><rect x="3" y="3" width="18" height="18" rx="2.5" strokeDasharray="2.6 2.2" /><rect x="7" y="7" width="4.5" height="4.5" rx="0.8" /><rect x="12.5" y="12.5" width="4.5" height="4.5" rx="0.8" /></> },
  selectAll: { label: '全選', section: '工具', body: <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M7.5 12.5l3 3 6-6.5" /></> },
  expand: { label: '展開', section: '工具', body: <path d="M9 5l7 7-7 7" /> },
  collapse: { label: '收合', section: '工具', body: <path d="M5 9l7 7 7-7" /> },
  variable: { label: '變數', section: '工具', body: <><path d="M4 8h16M4 16h16" /><circle cx="9" cy="8" r="2.3" /><circle cx="15" cy="16" r="2.3" /></> },
  themeLight: { label: '淺色', section: '工具', body: <><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" /></> },
  themeDark: { label: '深色', section: '工具', body: <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z" /> },
  themeAuto: { label: '跟著系統', section: '工具', body: <><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5v17A8.5 8.5 0 0 0 12 3.5z" fill="currentColor" /></> },
  details: { label: '詳細說明', section: '工具', body: <><rect x="3.5" y="3.5" width="17" height="17" rx="2" /><path d="M7.5 8h9M7.5 12h9M7.5 16h5" /></> },
  link: { label: '連接', section: '工具', body: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /> },

  // ── 模式
  modeDesign: { label: '設計', section: '模式', body: <><path d="M4 20V4l16 16z" /><path d="M8 16v-4.6l4.6 4.6zM4 8h2M4 12h2" /></> },
  modeWire: { label: '接線', section: '模式', body: <><path d="M9 7h6v5a3 3 0 0 1-6 0z" /><path d="M10.5 7V3.5M13.5 7V3.5M12 15v2.5A3.5 3.5 0 0 1 8.5 21H5" /></> },
  modeTest: { label: '程式與測試', section: '模式', body: <><path d="M7.5 7 3 12l4.5 5" /><path d="M11 7.5v9l8-4.5z" /></> },

  // ── 判讀
  good: { label: '沒問題', section: '判讀', body: <><circle cx="12" cy="12" r="9" /><path d="M8 12.5l2.8 2.8L16.5 9" /></> },
  warn: { label: '要注意', section: '判讀', body: <><path d="M10.7 4.2a1.5 1.5 0 0 1 2.6 0l7.6 13.3a1.5 1.5 0 0 1-1.3 2.2H4.4a1.5 1.5 0 0 1-1.3-2.2z" /><path d="M12 9.5v4.5" />{dot(12, 16.9, 1)}</> },
  bad: { label: '不行', section: '判讀', body: <><path d="M8.3 3h7.4L21 8.3v7.4L15.7 21H8.3L3 15.7V8.3z" /><path d="M9 9l6 6M15 9l-6 6" /></> },
  info: { label: '說明', section: '判讀', body: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5.5" />{dot(12, 7.8, 1.1)}</> },

  // ── 來源等級
  gradeA: { label: '實測', section: '來源等級', body: <><path d="M3.5 15.5 15.5 3.5l5 5-12 12z" /><path d="M6.5 12.5l1.4 1.4M9.5 9.5l2.1 2.1M12.5 6.5l1.4 1.4" /></> },
  gradeB: { label: '原廠資料', section: '來源等級', body: <><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4M9 12h6M9 15h6M9 18h4" /></> },
  gradeC: { label: '推算', section: '來源等級', body: <><rect x="5" y="3" width="14" height="18" rx="2" /><rect x="8" y="6" width="8" height="3.5" rx="0.5" />{dot(9, 13)}{dot(12, 13)}{dot(15, 13)}{dot(9, 16.5)}{dot(12, 16.5)}{dot(15, 16.5)}</> },
  gradeD: { label: '假設', section: '來源等級', body: <><path d="M12 3.5c4.7 0 8.5 3.2 8.5 7.2S16.7 18 12 18c-.9 0-1.8-.1-2.6-.4L5 20l1-3.6C4.5 15 3.5 13 3.5 10.7c0-4 3.8-7.2 8.5-7.2z" /><path d="M10 8.8a2.1 2.1 0 1 1 3 1.9c-.6.3-1 .8-1 1.5v.3" />{dot(12, 14.6, 0.9)}</> },

  // ── 檢視面板
  robot: { label: '整台機器人', section: '面板', body: <><rect x="5" y="8" width="14" height="11" rx="2" /><path d="M12 8V5.5M3 12v3M21 12v3M9.5 16h5" /><circle cx="12" cy="4.2" r="1.3" />{dot(9.5, 12.5, 1.2)}{dot(14.5, 12.5, 1.2)}</> },
  tree: { label: '結構樹', section: '面板', body: <><rect x="3" y="3" width="6" height="5" rx="1" /><rect x="13" y="10" width="8" height="4" rx="1" /><rect x="13" y="17" width="8" height="4" rx="1" /><path d="M6 8v11h7M6 12h7" /></> },
  library: { label: '零件庫', section: '面板', body: <><rect x="3" y="3" width="7.5" height="7.5" rx="1" /><rect x="13.5" y="3" width="7.5" height="7.5" rx="1" /><rect x="3" y="13.5" width="7.5" height="7.5" rx="1" /><path d="M17.25 14v6.5M14 17.25h6.5" /></> },
  checks: { label: '設計檢查', section: '面板', body: <><path d="M9 4H6.5A1.5 1.5 0 0 0 5 5.5v14A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5v-14A1.5 1.5 0 0 0 17.5 4H15" /><rect x="9" y="2.5" width="6" height="3" rx="1" /><path d="M8.5 13l2.5 2.5 4.5-5" /></> },
  live: { label: '即時數據', section: '面板', body: <path d="M3 3v18h18M7 15l3.5-4 3 2.5L19 7" /> },
  batch: { label: '公差模擬', section: '面板', body: <><path d="M3 20h18M3.5 19c3 0 4.5-12 8.5-12s5.5 12 8.5 12M8 20v-3M16 20v-3M12 20v-2" /></> },
  bom: { label: '零件與成本', section: '面板', body: <><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" /><path d="M9 8h6M9 11.5h6M9 15h3.5" /></> },
  factory: { label: '量產判定', section: '面板', body: <><path d="M3 21V10l5 3v-3l5 3v-3l5 3V4h3v17z" /><path d="M7 17h2M12 17h2" /></> },
  heat: { label: '溫度', section: '面板', body: <><path d="M10 13.5V5a2 2 0 0 1 4 0v8.5a4 4 0 1 1-4 0z" /><path d="M12 9v6.5" />{dot(12, 16.8, 1.6)}</> },
  strength: { label: '結構強度', section: '面板', body: <><rect x="3" y="13" width="18" height="3" rx="0.5" /><path d="M5 16l-2 4h4zM19 16l-2 4h4zM12 3.5V10M9.5 7.5 12 10l2.5-2.5" /></> },
  terrain: { label: '測試場地', section: '面板', body: <path d="M3 20h18M3 20l7-7h4l3-3h4M14 13v7M17 10v10" /> },
  wires: { label: '線徑與壓降', section: '面板', body: <><path d="M3 8c4 0 5 8 9 8s5-8 9-8M3 16c4 0 5-8 9-8s5 8 9 8" /></> },
} satisfies Record<string, Def>;

export type IconName = keyof typeof DEFS;
export const ICONS: Readonly<Record<IconName, Def>> = DEFS;
export const ICON_NAMES = Object.keys(DEFS) as IconName[];

// ── 對照表
/** 零件庫分類 → 圖示；新增分類時型別會要求補上 */
export const GROUP_ICON: Record<Group | '我的', IconName> = { 結構: 'catStructure', 關節: 'catJoint', 馬達: 'catMotor', 引擎與傳動: 'catEngine', 輪子: 'catWheel', 電源: 'catPower', 控制與感測: 'catControl', 我的: 'catMine' };
/** 依裝置種類 */
export const DEVICE_ICON: Record<DeviceKind, IconName> = {
  esp32: 'esp32', battery: 'battery', regulator: 'regulator', driver: 'driver', shifter: 'shifter', imu: 'imu', dcmotor: 'dcmotor', pwmServo: 'pwmServo', busServo: 'busServo',
  busAdapter: 'busAdapter', sonar: 'sonar', switch: 'switch', engine: 'engine', gearbox: 'gearbox', brake: 'hub',
  stepper: 'stepper', stepDriver: 'esc', bldc: 'bldc', esc: 'esc',
};
/** 依零件型號；沒列的看裝置種類、外形，最後看分類 */
export const TYPE_ICON: Record<string, IconName> = {
  plate: 'plate', rod: 'rod', tube: 'tube', boxTube: 'boxTube', angle: 'angle', channel: 'channel', poly: 'poly', ball: 'ball', stl: 'stl',
  bearing: 'bearing', slider: 'slider', ballJoint: 'ballJoint', gear: 'gear', pulley: 'pulley',
  wheel80: 'wheel', wheel: 'wheel', tyre: 'tyre', caster: 'caster', tank: 'tank', diff: 'diff', hub: 'hub', p45b: 'cell', p28a: 'cell',
  // 加工板（parts/featured.ts，併進 TYPES 前也先列著）
  machined: 'machined',
};
/** 主題切換：淺色、深色、跟著系統 */
export const THEME_ICON = { light: 'themeLight', dark: 'themeDark', auto: 'themeAuto' } as const satisfies Record<string, IconName>;
export const MODE_ICON = { design: 'modeDesign', wire: 'modeWire', test: 'modeTest' } as const satisfies Record<string, IconName>;
/** 設計模式的工具（Viewport 的 Tool）與常用動作 */
export const TOOL_ICON = {
  move: 'move', rotate: 'rotate', joint: 'turnJoint', mate: 'mate', box: 'boxSelect', align: 'align', snap: 'snap', undo: 'undo', redo: 'redo',
  copy: 'copy', mirror: 'mirror', remove: 'remove', hide: 'hide', show: 'show', isolate: 'isolate', fit: 'fit',
  drag: 'dragMove', magnet: 'magnet', magnetOff: 'magnetOff', numeric: 'numeric',
} as const satisfies Record<string, IconName>;
/** 判讀狀態：checks.ts 的 Finding.level 是 bad／warn／info */
export type Tone = 'good' | 'warn' | 'bad' | 'info';
export const TONE_ICON = { good: 'good', warn: 'warn', bad: 'bad', info: 'info' } as const satisfies Record<Tone, IconName>;
/** 各處的判讀字眼統一成四種：checks 的 bad／warn／info、insight 的 good／watch／bad、表格的 ok */
export function toneOf(level: string | boolean | null | undefined): Tone {
  if (level === true || level === 'good' || level === 'ok' || level === 'pass') return 'good';
  if (level === false || level === 'bad' || level === 'danger' || level === 'fail') return 'bad';
  if (level === 'warn' || level === 'watch') return 'warn';
  return 'info';
}
export const GRADE_ICON = { A: 'gradeA', B: 'gradeB', C: 'gradeC', D: 'gradeD' } as const satisfies Record<Grade, IconName>;

/**
 * 零件型號或分類名稱 → 圖示名稱。
 * 順序：型號表 → 分類名稱 → 裝置種類 → 外形（自由外形、STL）→ 分類；都查不到回傳 'generic'。
 */
export function iconFor(key: string | null | undefined): IconName {
  if (!key) return 'generic';
  if (Object.hasOwn(TYPE_ICON, key)) return TYPE_ICON[key];
  if (Object.hasOwn(GROUP_ICON, key)) return GROUP_ICON[key as Group];
  const t = Object.hasOwn(TYPES, key) ? TYPES[key] : undefined;
  if (!t) return 'generic';
  if (t.device && Object.hasOwn(DEVICE_ICON, t.device)) return DEVICE_ICON[t.device];
  if (t.shape === 'poly') return 'poly';
  if (t.shape === 'mesh') return 'stl';
  return Object.hasOwn(GROUP_ICON, t.group) ? GROUP_ICON[t.group] : 'generic';
}

/** 拖曳零件時的游標與提示（plan.md 4.5）；Viewport 的拖曳提示框照這個順序列 */
export const DRAG_CURSOR = { hover: 'grab', dragging: 'grabbing', handle: 'grab', typing: 'text', blocked: 'not-allowed' } as const;
export const DRAG_HINTS: readonly { key: string; icon: IconName; text: string }[] = [
  { key: 'Shift', icon: 'axisX', text: '只沿一個方向' },
  { key: 'Alt', icon: 'axisZ', text: '只上下' },
  { key: 'Ctrl', icon: 'magnetOff', text: '暫時不吸附' },
  { key: '數字', icon: 'numeric', text: '直接打位移，Tab 換方向，Enter 確定' },
  { key: 'Esc', icon: 'close', text: '取消，回到原位' },
];
/** 把手的軸名與顏色，和右下方向標一致：前紅、左綠、上藍。顏色是 icons.css 的變數，深色主題自動換；3D 裡要實際色碼時用 getComputedStyle 讀 */
export const AXIS_LABEL = { x: { icon: 'axisX', name: '前後', color: 'var(--axis-x)' }, y: { icon: 'axisY', name: '左右', color: 'var(--axis-y)' }, z: { icon: 'axisZ', name: '上下', color: 'var(--axis-z)' } } as const satisfies Record<'x' | 'y' | 'z', { icon: IconName; name: string; color: string }>;

// ── 元件
type IconProps = Omit<SVGProps<SVGSVGElement>, 'name'> & {
  name: IconName;
  /** 像素；預設 18，跟 13–14 px 的字搭配 */
  size?: number;
  /** 換掉預設的中文標籤（例如「刪除 3 個零件」） */
  label?: string;
  /** 旁邊已經有同樣文字時設 true：螢幕閱讀器略過，滑過仍顯示提示 */
  decorative?: boolean;
};
export function Icon({ name, size = 18, label, decorative, className, ...rest }: IconProps) {
  const d = ICONS[name] ?? ICONS.generic, text = label ?? d.label;
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"
      className={className ? `ico ${className}` : 'ico'} data-icon={name} focusable="false"
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': text })} {...rest}>
      <title>{text}</title>
      {d.body}
    </svg>
  );
}
/** 零件型號或分類的圖示 */
export const PartIcon = ({ type, ...rest }: Omit<IconProps, 'name'> & { type: string }) => <Icon name={iconFor(type)} label={rest.label ?? (Object.hasOwn(TYPES, type) ? TYPES[type].name : undefined)} {...rest} />;
/** 判讀：形狀（圓勾、三角、八角叉）與顏色一起表達，色弱也分得出來 */
export const ToneIcon = ({ tone, ...rest }: Omit<IconProps, 'name'> & { tone: Tone }) => <Icon name={TONE_ICON[tone]} className={`tone-${tone}`} {...rest} />;
const GRADE_TEXT: Record<Grade, string> = { A: '實測', B: '原廠資料', C: '推算', D: '假設' };
/** 來源等級徽章：圖示＋字母＋（可選）白話 */
export function GradeBadge({ grade, words, title }: { grade: Grade; words?: boolean; title?: string }) {
  return (
    <span className="grade-badge" data-grade={grade} title={title ?? `${grade} 級：${GRADE_TEXT[grade]}`}>
      <Icon name={GRADE_ICON[grade]} size={14} decorative />{grade}{words && <span>{GRADE_TEXT[grade]}</span>}
    </span>
  );
}
