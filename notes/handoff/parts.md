# 零件庫擴充交接（2026-12-11）

檔案：`src/core/parts/extra.ts`（`export const EXTRA: Record<string, PartType>`）、`test/extra.test.ts`。
這次沒有改其他檔案。`EXTRA` 還沒併進索引，所以介面上看不到這些零件。

## 怎麼併進索引（主工作階段做）

1. `src/core/doc.ts`：
   ```ts
   import { EXTRA } from './parts/extra.ts';
   export const TYPES: Record<string, PartType> = { ...STRUCTURE, ...DRIVES, ...ELECTRONICS, ...EXTRA };
   ```
   id 都沒有和現有零件重複（測試會檢查）。
2. 併好以後，`test/extra.test.ts` 開頭的 `beforeAll`（暫時把 EXTRA 登記進 TYPES）就不需要了，可以刪掉，也可以留著（id 已存在時不會覆蓋）。
3. `edit.test.ts` 的「每種零件的每個數值都有來源」會自動涵蓋新零件。
4. 建議跑：`npx tsc --noEmit`、`npx vitest run --dir test`。我只跑了 `extra`（99 項通過）和 tsc。
5. `extra.ts` 從 `drives.ts` 匯入 `KGCM`、`LEADS`；`motorBody`、`servoPins` 沒有匯出，所以在 `extra.ts` 複製了一份。若要去重，可以從 `drives.ts` 匯出再改用。

## 新零件與來源

全部查詢日期 2026-12-11。「規格書」是原廠 PDF，「產品頁」是原廠或代理商頁面。

### 有刷減速馬達（device `dcmotor`，Pololu，12 V，含霍爾編碼器）
| id | 型號 | 減速比 | 空載 rpm | 堵轉 kg·cm | 來源 |
|---|---|---|---|---|---|
| motor37x19 | Pololu 4751 | 18.75 | 530 | 8.5 | https://www.pololu.com/product/4751/specs |
| motor37x70 | Pololu 4754 | 70 | 150 | 27 | https://www.pololu.com/product/4754/specs |
| motor37x100 | Pololu 4755 | 102.08 | 100 | 34 | https://www.pololu.com/product/4755/specs |
| motor37x131 | Pololu 4756 | 131.25 | 76 | 45 | https://www.pololu.com/product/4756/specs |
| motor25x34 | Pololu 4844 | 34.014 | 300 | 11 | https://www.pololu.com/product/4844/specs |
| motor25x47 | Pololu 4845 | 46.85 | 220 | 15 | https://www.pololu.com/product/4845/specs |
| motor25x75 | Pololu 4846 | 74.83 | 130 | 22 | https://www.pololu.com/product/4846/specs |
| motor25x99 | Pololu 4847 | 98.78 | 100 | 29 | https://www.pololu.com/product/4847/specs |

- 37D 是 64 CPR、25D HP 是 48 CPR（馬達軸），輸出軸計數用頁面上的值（B）。
- 每安培扭力與摩擦是 C：堵轉扭力 ÷（堵轉電流 − 空載電流）、空載電流 × 每安培扭力。轉子慣量和熱阻是 D，跟 `drives.ts` 同系列的假設一樣。
- 連續扭力用原廠的系列建議（37D 10 kg·cm、25D 4 kg·cm，B）。**例外：4751 的堵轉只有 8.5 kg·cm，比系列建議還小，改成堵轉的一半（D）。**
- 價格是 Pololu 頁面上的數量折扣（USD）。

### PWM 伺服（device `pwmServo`，Feetech 原廠規格書，Pololu 代管）
| id | 型號 | 電壓 | 堵轉 kg·cm／A | 空載 | 規格書 |
|---|---|---|---|---|---|
| fs90 | FS90-C | 6 V | 1.5／0.8 | 0.10 s/60°、120 mA | https://www.pololu.com/file/0J1435/FS90-specs.pdf |
| fs5106b | FS5106B（A/0，2021-07-29） | 6 V | 6／2.2 | 0.105 s/60°、160 mA | https://www.pololu.com/file/0J1432/FS5106B-specs.pdf |
| ft5313m | FT5313M | 6 V | 13.8／1.8 | 0.103 s/60°、300 mA | https://www.pololu.com/file/0J1411/FT5313M-specs.pdf |
| ft5121m | FT5121M | 7.4 V | 20.5／1.8 | 0.12 s/60°、260 mA | https://www.pololu.com/file/0J1410/FT5121M-specs.pdf |

- 脈寬對角度：FS5106B 500–2500 µs = 180°；其他三顆 900–2100 µs = 120°（B）。設計角度預設 ±60° 或 ±90°。
- **注意：FT5313M、FT5121M 的規格書堵轉電流只有 1.8 A，但 Pololu 自己量到瞬間超過 4 A／5 A。** 用規格書值推得 kt/ke ≈ 1.8（其他零件都在 0.5–1），表示規格書電流可能偏低。模擬出來的扭力對，但電流會低估，量產前要實測。
- FS90：Pololu 自測堵轉 0.6 A，規格書 0.8 A，採規格書。
- 轉子慣量、出全力角度誤差、熱阻是 D；原廠只給運行環境溫度，沒有繞組上限，所以溫度上限是 D 80 °C。

### 匯流排伺服（device `busServo`）
| id | 型號 | 電壓 | 堵轉／額定 kg·cm | 來源 |
|---|---|---|---|---|
| sts3250 | Feetech STS3250 | 12 V（6–12 V） | 50／16 | https://www.feetechrc.com/562636 |
| sts3046 | Feetech STS3046 | 7.4 V（6–7.4 V） | 40／13.3 | https://www.feetechrc.com/74v-40-kgcm-metal-shell-steel-teeth-360-degree-magnetic-code-single-shaft-ttl-serial-port-steering-gear |
| st3020 | Waveshare ST3020 | 12 V（6–14 V） | 25／未標示 | https://www.waveshare.com/wiki/ST3020_Servo |

- 模擬裡的匯流排 device 是照 STS3215 的暫存器做的（`feetech.ts`）。這三顆都是 Feetech STS 系列（4096 解析度、TTL 單線；ST3020 的範例程式用 SMS_STS），但原廠頁沒有暫存器表，所以「暫存器相容」是推定，寫在 limits。
- STS3046 原廠列表頁寫 40 kg·cm @6 V、詳細頁寫 @7.4 V，採詳細頁。
- ST3020 重量 97 g 是 C：抓網頁時那一行不是逐字讀到，需要再看一次。
- 待機電流、過熱保護溫度（70 °C）原廠沒寫，沿用 STS3215（D）。
- STS3250 外形與 STS3215 相同（45.22×24.72×35 mm），雙軸畫法照抄；STS3046、ST3020 用標準伺服的簡化方塊，軸心位置是示意。

### 鋰離子電芯（device `battery`，Molicel）
| id | 型號 | 標稱 | 容量 | 最大放電 | 來源 |
|---|---|---|---|---|---|
| p45b | INR-21700-P45B | 3.6 V | 4.5 Ah | 45 A | https://www.molicel.com/product/inr-21700-p45b/ |
| p28a | INR-18650-P28A | 3.6 V | 2.8 Ah | 35 A | https://www.molicel.com/product/inr-18650-p28a/ |

- 規格書 PDF 要填表才能下載，沒有拿到。充飽 4.2 V 是 C（鋰離子常見值）；P45B 內阻用產品頁的最大 13.8 mΩ 加連接片估 20 mΩ（C）；P28A 內阻沒有標示（D）。溫度上限、熱阻是 D。
- 模擬的電源軌會把同一條電源上的電池電壓相加（`sim.ts` 的 `Rail`），所以理論上可以 3 顆 P45B 當 3S；但我沒有驗證 `circuit.ts` 的接線檢查接不接受電池串聯，單顆 3.6 V 也推不動 6 V 以上的零件。沒有保護板。
- 沒有報價，價格是 `null`。

## 沒有做、以及原因

- **無刷馬達＋電調：現有 device 無法誠實表達，沒有加。** `dcmotor` 必須接 H 橋 `driver` 的 OUTA/OUTB，模型是有刷馬達的 V = IR + keω；電調是吃伺服脈寬（油門）的三相驅動，不能逆轉也沒有 INA/INB。硬套會讓接線檢查和行為都錯。要支援需要：
  - 新 device（例如 `bldc`），腳位 `V+`、`GND`、`SIG`（1000–2000 µs 油門），可選 `TLM`；
  - 規格：KV（rpm/V）、繞組電阻 Rm、空載電流 I0、極對數、電調連續／瞬間電流、油門到平均電壓的對應、電調延遲、是否可逆轉（3D 模式）、電調內阻與溫度上限；
  - 模擬：`stepServo` 那種「依脈寬算占空比 → 馬達方程式」可以直接沿用，只是沒有位置迴路。
- **驅動板：沒有加。** 電路只認 VNH 式的 INA／INB／PWM 三腳。常見的 DRV8871（只有 IN1／IN2）、DRV8874（PH／EN）、TB6612（雙通道）腳位與控制方式都不同，硬套會讓腳位意義錯。要加就得讓 `circuit.ts` 支援其他控制模式。
- **感測器：沒有加。** `imu`、`sonar` 的模擬是照 LSM6DSO、HC-SR04 的行為寫的，換型號不誠實。`switch`（微動開關）原本想加 Omron D2F，但原廠頁擋自動讀取（403），查不到動作力，所以不加。而且這次的 device 範圍只有 dcmotor／pwmServo／busServo／battery／driver。
- **鋰聚合物電池組：沒有加。** Gens ace 頁面限流（429），商品卡只有重量和尺寸，沒有內阻、放電倍率說明。

## 驗證

- `npx tsc --noEmit`：通過。
- `npx vitest run --dir test extra`：99 項通過，內容有：
  - 跟 `edit.test.ts` 一樣的來源、日期、等級檢查；
  - 至少一個 B 級數值附網址；C 級有寫推算方式；D 級來源就是「假設，尚無來源」；
  - 價格有來源和日期；
  - 重量 3 g–1 kg，外形每邊 8–150 mm；
  - 馬達方程式：堵轉電流 > 空載電流、堵轉扭力 > 連續扭力、瞬間 > 連續、kt/ke 在 0.3–3、最大機械功率 < 電功率；
  - 編碼器計數 = 48 或 64 × 減速比；
  - PWM 伺服的脈寬角度範圍、腳位；匯流排伺服的 ID、DATA 腳、供電範圍包含額定電壓；
  - 電池：充飽 ≥ 標稱、能量密度 100–300 Wh/kg、最大電流時內阻壓降小於標稱一半；
  - 每個致動器都能用 `compile()` 編出 MuJoCo XML（沒有實際跑 MuJoCo 模擬）。
