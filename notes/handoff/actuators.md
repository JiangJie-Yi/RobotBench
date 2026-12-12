# 致動器擴充交接（2026-12-12）

新檔案（沒有改其他檔）：
- 模型：`src/core/models/stepper.ts`、`bldc.ts`、`pneumatic.ts`、`hydraulic.ts`、`tendon.ts`、`spring.ts`
- 型錄：`src/core/parts/actuators2.ts`（`export const ACTUATORS2: Record<string, PartType>`，另匯出 `PULL_OUT` 曲線讀值）
- 測試：`test/models.test.ts`（34 項）、`test/actuators2.test.ts`（126 項）

`ACTUATORS2` 還沒有併進索引，所以介面上看不到。零件都**沒有設 device**：模擬裡馬達、缸只是沒有動力的關節，彈簧是帶剛性的被動關節。

## 1. 併進索引

```ts
// src/core/doc.ts
import { ACTUATORS2 } from './parts/actuators2.ts';
export const TYPES = { ...STRUCTURE, ...DRIVES, ...ELECTRONICS, ...EXTRA, ...FEATURED, ...AUTOMOTIVE, ...ACTUATORS2 };
```
id 沒有撞名（測試會檢查）。併好後 `actuators2.test.ts` 開頭的 `beforeAll` 可以刪，也可以留著（id 已存在就不覆蓋）。`edit.test.ts` 的來源檢查會自動涵蓋。

## 2. 模型介面（全部是純函式，不改傳入的 state）

每個模組都有 `step(params, state, input, dt) → { state, force 或 torque, current, heat, … }`，以及 `xxxFromSpec(...)` 把型錄 spec 轉成模型參數。

| 模組 | 輸入（由 sim 提供） | 輸出 | 從型錄組參數 |
|---|---|---|---|
| stepper | `pulses`（這段時間的脈衝數，正負＝方向）、`enable`、`theta`、`omega`（馬達軸）、`vs`、`tw`（繞組溫度） | `torque`、`current`（電源）、`heat`（繞組）、`heatDriver`、`slipped`、`ia/ib` | `stepperFromSpec(馬達 s, 驅動器 s, { Vs, I, microsteps })` |
| bldc | `cmd`（−1…1）、`vdc`、`omega`、`tw` | `torque`、`current`、`heat`（馬達）、`heatEsc`、`phase` | `bldcFromSpec(馬達 s, 電調 s, 'sixstep' \| 'foc')`；油門脈寬用 `throttle(us, reversible)` |
| pneumatic | `u`（閥命令）、`ps`（供氣絕對壓）、`x`、`v`（活塞，伸出為正） | `force`（已扣動摩擦）、`pressureForce`、`current`（線圈）、`heat`、`air`（kg/s） | `pneuFromSpec(缸 s, 閥 s, '5/2' \| '5/3')` |
| hydraulic | `u`、`pumpSpeed`（rad/s）、`x`、`v` | `force`、`pressureForce`、`current`、`heat`（油路＋泵＋線圈）、`pumpTorque`、`pumpFlow`、`reliefFlow` | `hydFromSpec(缸, 泵, 閥, 油=泵, { crack, lineP, lineA })` |
| tendon | `length`、`lengthRate`、`slide` | `force`（致動器端）、`forceLoad`（負載端）、`heat` | `tendonFromSpec(s, 原長, 包角)` |
| spring | `x`（長度或角度）、`v` | `force` 或 `torque`、`heat`（阻尼） | `springFromSpec('compression' \| 'extension' \| 'torsion', s)` |

狀態初值：`stepperInit(theta)`、`bldcInit()`、`pneuInit()`、`hydInit()`、`tendonInit()`、`springInit()`。

## 3. 接進 sim.ts（主工作階段做）

每個模擬步（`TIMESTEP` = 0.5 ms）做一樣的事：

```ts
const q = data.qpos[adr], w = data.qvel[dof];          // 關節位置、速度
const out = model.step(p, st, { ...命令, theta: q, omega: w }, TIMESTEP);
st = out.state;
sim.force[dof] += out.torque;                           // 或 out.force（滑動關節）
rail.take(out.current);                                 // 從供電軌抽電流
heat.step(out.heat, TIMESTEP); board?.step(out.heatDriver ?? out.heatEsc, TIMESTEP);
```

- **熱**：馬達用 `Heat.of(id, 'winding', r.s, ambient)`（型錄 spec 已有 `rwh/rha/tauW/tauH/tmax`），驅動器、電調用 `Heat.of(id, 'board', r.s, ambient)`（spec 有 `rth/tau/tshut`）。繞組溫度回傳給模型的 `tw`，電阻會隨溫度改變。
- **電路**：`current` 都是「從電源抽的電流」，負值是回生。氣壓、液壓的 `current` 是線圈電流。
- **減速比**：步進、無刷的扭矩是馬達軸；如果接齒輪或皮帶，由現有傳動處理。關節的 `armature` 已經設為轉子慣量。
- **滑動關節方向**：缸的關節 0 = 完全縮回、正 = 伸出；`x` 直接用 qpos。

### 和主工作階段正在做的「可組合通用行為」的對應

| 通用行為 | 用在 |
|---|---|
| 直流馬達方程式 | **無刷六步換相可以直接用**：等效 R = 線間電阻 + 電調導通電阻、ke = kt = 1/(KV·π/30)、占空比 = 油門。FOC 要另外的「電流命令＋電壓圓上限」行為（`bldc.ts` 有）。 |
| 線性致動器 | 氣壓缸、液壓缸：輸出是力，輸入是閥命令；需要每個缸自己的壓力狀態（不能只用 kp/kv）。 |
| 被動彈簧與阻尼 | 三種彈簧。**MuJoCo 的關節彈簧是雙向線性的**：壓縮彈簧超過自由長、扭轉彈簧反方向，現在用關節範圍擋住。要正確就需要「單邊彈簧」：力 = `spring.step()`，不要用關節 stiffness。 |
| 開關或感測輸入 | 電磁閥線圈（GPIO 經 MOSFET）、步進的 STEP/DIR/EN、電調的油門脈寬。 |

需要新增的 device 或行為（建議）：
1. `stepper`（馬達）＋ `stepDriver`（驅動器）：驅動器數 STEP 腳的上升沿（MicroPython 的 PWM 或 GPIO 翻轉），DIR、EN 是邏輯輸入；馬達的 1A/1B/2A/2B 接驅動器輸出。
2. `bldc`（馬達）＋ `esc`（電調，腳位 V+、GND、SIG 油門脈寬）＋ `focDriver`（ODrive S1：DC+、DC−、CAN 或 STEP/DIR）。
3. `pneuCylinder` ＋ `valve`（線圈＋、線圈−；24 V 線圈 15 mA，要 MOSFET 或繼電器）＋ 氣源（現在 `ps` 是常數輸入；要模擬壓縮機與儲氣筒時，用同一套 ISO 6358 流量加一個容積節點）。
4. `hydCylinder` ＋ `pump`（泵軸用 `pumpTorque` 接到帶動它的馬達或引擎）＋ `hydValve`。
5. 線繩：路徑長度用 MuJoCo 的 spatial tendon（`OBJ.tendon` 已存在）算，張力用 `tendon.step()` 施加在兩端；或直接用 MuJoCo tendon 的 `limited` + 剛性，但那樣沒有絞盤摩擦、也不能只拉不推。
6. 材料表缺 UHMWPE（Dyneema，比重 0.97–0.98），所以 `dyneema25` 的重量是固定 0.5 m 的值。

### 圖示（rb-uiux 已畫好）
新增 device 種類時，tsc 會要求在 `icons.tsx` 的 `DEVICE_ICON` 補對照。圖示已有 `stepper`、`bldc`、`esc`、`cylinder`、`cable`、`spring` 六個，對應：步進馬達與驅動器 → stepper／esc（驅動器）、無刷 → bldc、電調與 FOC 驅動器 → esc、氣壓缸與液壓缸 → cylinder、線繩 → cable、彈簧 → spring。專屬型號要不同圖示就加在 `TYPE_ICON`。介面只用 `name`（短標題）、`model`、`desc`、`limits` 四個欄位（plan.md 4.6）。

### 建議腳位（現在零件沒有腳位，接線檢查不會認得）
- 步進驅動器：VMOT（supply 8.2–45 V／8–35 V）、GND、VDD（A4988 才有，3–5.5 V）、STEP、DIR、EN（in）、1A、1B、2A、2B（motor）。
- 步進馬達：1A、1B、2A、2B（motor）。
- 航模電調：V+（supply）、GND、SIG（in，1000–2000 µs）；三條馬達線。
- 電磁閥：COIL+、COIL−。

## 4. 模型的物理與驗證

| 模型 | 寫法 | 測試怎麼驗 |
|---|---|---|
| 步進 | 兩相混合式，N_r = 50；k_m = 保持轉矩 /(√2·額定電流)；每相 H 橋 ±Vs、追電流命令（子步 ≤ 20 µs，指數解）；失步＝落後超過半個電氣週期 | 靜態回復扭矩最大值 = k_m·I；銅損 = R·I²；400／1000／2000 全步/s 時，負載 0.85 × 解析拉出轉矩不失步、1.1 × 上限就失步；拉出轉矩隨轉速下降；與 Pololu 2267 規格書曲線同量級（0.6–1.6 倍）；溫升接 `Heat` |
| 無刷 | 六步換相：直流等效＋電調限流（反解占空比）；FOC：dq，電壓圓 Vdc/√3，i_q 夾在可達區間；空載損失 = Ke·I0 | 空載轉速 ≈ KV × V（六步與 FOC）；D5065 的 (√3/2)·Ke = 原廠 0.031 N·m/A；堵轉時被限流；輸入功率 − 輸出功率 = 發熱；超速時回生；MN3110 在 10 V 的空載電流 = 型錄 0.3 A |
| 氣壓 | ISO 6358（C、b，接近 1 時線性段）；多變過程；緩衝區排氣走針閥（C 串聯） | 出力 = P × A（對照 SMC 理論出力表 ø10、ø16）；阻流與 b 處連續；密閉缸室 pV^n 不變；伸出到底時壓力回到供氣壓；有緩衝時末端速度降到一半以下 |
| 液壓 | 準靜態供油節點（二分法）；缸室隱式尤拉；管路層流／Blasius；閥 Q = Q_n·√(Δp/Δp_n) | Hagen–Poiseuille 與 Blasius；無負載速度 = Q/A；頂到底時壓力 = 溢流壓力、全部流量溢流、發熱 ≈ 泵軸功率；Δp = β·A·Δx/V；洩漏衰減率 |
| 線繩 | 平均張力 = EA·應變；兩端比 = e^(±μθ)，用 tanh(滑動速度) 平滑 | 張力比 = e^(μθ)；鬆弛時 0；斷裂 |
| 彈簧 | 壓縮（密著變硬止擋）、拉伸（初拉力）、扭轉；Wahl 剪應力；阻尼器 | 公式與 Lee Spring 三個型號的型錄剛性互相核對（壓縮、拉伸都在原廠公差內，扭轉差 5%） |

效能：步進每步約 25 個子步、氣壓約 40 個子步（死容積越小越多）、液壓約 0.16 ms 一步（二分法），一兩顆沒問題；很多顆液壓缸時要再優化。

## 5. 型錄

全部查詢日期 2026-12-12。價格都是 `null`（沒有報價）。

| id | 型號 | 重點來源 |
|---|---|---|
| nema17x38 | Pololu 2267（SOYO SY42STH38-1684A）1.68 A、36 N·cm | https://www.pololu.com/file/0J714/SY42STH38-1684A.pdf |
| nema17x47 | Pololu 1200（SOYO SY42STH47-1206A）1.2 A、3.17 kg·cm | https://www.pololu.com/file/0J685/SY42STH47-1206A.pdf |
| drv8825 | Pololu 2133（TI DRV8825） | https://www.pololu.com/product/2133、TI SLVSA73F |
| a4988 | Pololu 1182（Allegro A4988） | https://www.pololu.com/product/1182 |
| d5065 | ODrive D5065 270KV | https://docs.odriverobotics.com/v/latest/hardware/odrive-motors.html |
| mn3110 | T-Motor MN3110 KV700 | https://store.tmotor.com/goods.php?id=334 |
| odriveS1 | ODrive S1 | https://docs.odriverobotics.com/v/latest/hardware/s1-datasheet.html |
| xrotor40 | Hobbywing XRotor Micro 40A BLHeli_32 | https://www.hobbywing.com/en/products/xrotor-micro-30a--40a-blheli_32-dshot1200179 |
| cj2b16x45、cj2b16x45a、cj2b10x30 | SMC CJ2（橡膠緩衝／氣緩衝） | https://static.smc.eu/pdf/CJ2-Z-D_EU.pdf、SMC Data 3 理論出力 |
| syj314、syj334 | SMC SYJ3000 5/2 單電控、5/3 中封（C、b 依 ISO 6358） | https://docs.rs-online.com/014c/A700000013269868.pdf（RS 轉載原廠型錄） |
| rc50 | Enerpac RC50 單動缸 | https://www.enerpac.com/en-us/cylinders/general-purpose-cylinder/RC50 |
| alp1 | Marzocchi ALP1-D-2 齒輪泵＋ Shell Tellus S2 M 46 油 | Marzocchi ALP 型錄（轉載）、Shell TDS |
| hydValve | 自訂液壓方向閥＋溢流閥（全部 D） | — |
| springLC026、springLEM080、springLTL045 | Lee Spring 壓縮、拉伸、扭轉 | leespring.com 產品頁 |
| cable7x19 | Sava 7×19 不鏽鋼 0.063" | https://www.savacable.com/stainless-steel-cable-bare-7x19-commercial-1363 |
| dyneema25 | Samson AmSteel-Blue 7/64" | https://www.samsonrope.com/amsteel--blue |

### 要注意的數據（量產前要實測或再確認）
- **步進**：2267 沒有轉子慣量、定位轉矩（D）。1200 的規格書拉出曲線低速段（約 45 N·cm）比保持轉矩（31 N·cm）還高，彼此矛盾；重量規格書 365 g、產品頁 350 g。熱阻由「溫升 80 K max」反推（C），繞組／外殼分配是 D。溫度上限用 B 級絕緣 130 °C（C）。模擬在約 2500 全步/s 附近有中頻共振造成的失步，黏滯阻尼是 D，要實測。
- **無刷**：MN3110 原廠沒寫內阻是線間還是每相（當作線間）；最大電流是 180 秒值。D5065 的空載電流、轉子慣量、外形都沒有原廠資料（D）；重量 420 g 只在 ODrive 自己的試算表。S1 的「連續 40 A」要加散熱板，沒有約 20 A。XRotor 原廠頁沒寫 3D 反轉。
- **氣壓**：CJ2 型錄沒有摩擦，靜摩擦用最低使用壓力 × 面積反推（是上限，C）。最高使用壓力 0.7 MPa 是 PDF 抽字「10.7」判定（1 是註腳），要目視確認。桿徑取自外形尺寸表 D 欄。SY3000 的 C、b 沒拿到原始型錄，所以改用 SYJ3000。Festo（DSNU、VUVG）網站擋自動讀取。
- **液壓**：RC50 是單動彈簧回程，回程彈簧力型錄沒給（D）；缸徑由有效面積換算。ALP1 的效率是原廠「參考值」，重量沒給；最低轉速 600 或 800 rpm 沒確認是哪個。油的體積模數沒有原廠資料（D，1.4 GPa；有軟管時更低）。方向閥與溢流閥沒有找到小型號的完整規格，所以是自訂零件。
- **線繩**：鋼索的 EA 兩個來源差一倍（Lexco 公式約 107 kN、S3i 典型 E × 金屬截面約 48 kN），公差寫成範圍。摩擦係數來自論文（φ6–8 mm 鋼索）與 UHMW 塊材資料，不是這兩條線本身。
- **彈簧**：扭轉彈簧原廠頁單位標籤錯（扭矩寫成 N/mm），用最大扭矩 ÷ 角度核對。

## 6. 驗證

- `npx vitest run --dir test models actuators2`：160 項通過（models 34、actuators2 126）。
- `npx tsc --noEmit`：我的檔案沒有錯誤。交件時唯一的錯誤在 `src/core/partAI.ts:367`（別的工作階段正在改的檔）。
- 沒有開瀏覽器、沒有跑 MuJoCo 模擬（只確認 `compile()` 編得出 XML）。
