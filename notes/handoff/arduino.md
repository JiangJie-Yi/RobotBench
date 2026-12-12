# Arduino C++ 控制程式（模擬 API）

2026-12-12。照 `notes/handoff/controllers.md` 的第 2 步做：使用者寫的 `.ino` 在瀏覽器裡用 clang（`@yowasp/clang`，ISC）編成 WebAssembly，Arduino 的函式由模擬器提供。

## 一句話

**這是「模擬 API」，不是跑真的晶片指令。** `digitalWrite`、`Wire`、`Servo` 這些函式由模擬器實作，每呼叫一次讓物理往前走一小段時間；兩次呼叫之間的純運算在模擬裡不花時間，所以 `setup`／`loop` 跑多快不代表實機速度。

## 檔案

| 檔案 | 做什麼 |
|---|---|
| `src/arduino/core/*.h`、`core.cpp` | Arduino 核心（C++）：`Arduino.h`、`Wire.h`、`Servo.h`／`ESP32Servo.h`、`ESP32Encoder.h`、`HardwareSerial.h`、`WString.h`。和使用者程式一起編譯 |
| `src/arduino/core/rb_hw.h` | 模擬器提供的硬體呼叫（WASM import，模組名 `rb`），一個對應 `sim.hw` 的一個函式 |
| `src/arduino/runtime.ts` | 在模擬 Worker 裡執行編好的 WASM：接上 `sim.hw`、跑 `setup` 與 `loop`、補送中斷、`Serial` 印到輸出區 |
| `src/arduino/sketch.ts` | `.ino` 前處理（自動 `#include <Arduino.h>`、補函式宣告、`#line` 對回行號）、解析 clang 錯誤、常見錯誤換成白話 |
| `src/arduino/toolchain.ts` | clang 參數、檔案樹、快取名稱 |
| `src/arduino/compiler.worker.ts` | 編譯 Worker：只有切到 C++ 並按執行時才建立，在裡面才 `import('@yowasp/clang')` |
| `src/arduino/compile.ts` | 主執行緒呼叫端：進度、取消、同一份程式不重編 |
| `src/arduino/editor.ts`、`editor.css` | 編輯器的 C++ 上色與錯誤行標記（動態載入） |
| `src/arduino/useCpp.ts` | 給 Workbench 用的 hook（在首頁，只放狀態與 Compartment） |
| `src/arduino/actions.ts` | 起始程式、執行前編譯、印錯誤（動態載入） |
| `src/arduino/constants.ts` | 版本、下載大小、快取名稱（首頁也會用，不能 import 大東西） |
| `src/ui/LangSwitch.tsx`、`langswitch.css` | 程式區標題列：語言切換、下載進度、編譯狀態（進到「程式與測試」才載入） |
| `src/arduino/boards.ts` | 板子設定：ESP32 可用；Uno、Pico 只留介面 |
| `src/ui/LangSwitch.tsx`、`langswitch.css` | 編輯器上方的細標題列：語言切換、編譯狀態、「模擬 API」說明 |
| `src/programs/car.ino`、`arm.ino` | 平衡車、手臂的 Arduino 版 |
| `test/arduino.test.ts`、`test/arduinoSketch.test.ts` | 測試 |

## 下載與快取

- 編譯器約 104 MB（`llvm.core.wasm` 74 MB＋`llvm-resources.tar` 30 MB，含 wasi-libc 與 libc++）。**平常完全不載入**：首頁只多了語言切換與 hook；編譯器、C++ 上色、`.ino` 範例都是另外的檔案，切到 C++ 才載入。
- 首頁大小（`npm run build` 的 `index-*.js`）：改動前 1,934.34 kB（gzip 616.06），改動後 1,939.60 kB（gzip 619.24），多 5.26 kB；CSS 31.67 kB 沒變。多的是 `useCpp` hook 與 Workbench／Batch／useDoc／doc.ts 的接線，這些要在首頁才能決定編輯器用哪種語言。**不要在首頁 import `@codemirror/lint` 或 `StreamLanguage`**：首頁已經用到這兩個模組的一小部分，打包器會把整段併進首頁（試過，多 28 kB）。
- 進度條：`commands['clang++']` 第一步用 `-###` 呼叫 `runLLVM` 時不會轉交 `fetchProgress`，所以 worker 先呼叫 `runLLVM(null, {}, { fetchProgress })`，只下載、不執行。升級 `@yowasp/clang` 後要再確認進度條會動。
- 第一次按「執行」時下載，標題列顯示進度與「取消」。下載的檔案存進 Cache Storage（名稱 `robotbench-clang-<版本>`），全部下載完才寫一個完成記號；取消或中斷時，已經完整下載的單檔會留著（沒有完成記號仍算「還沒下載」），下次接著下載缺的。新版下載完會刪掉其他 `robotbench-clang-*` 快取（舊版每份約 104 MB）。
- 離線或下載失敗：輸出區用白話說明，MicroPython 照常可用。
- 編譯 Worker 閒置 3 分鐘後關掉，釋放記憶體；再編譯時從快取載入（Node 實測一次編譯含載入約 1.5 秒）。

## Arduino API 與 MicroPython 的對應

每個函式只呼叫一次 `sim.hw`，花的時間和 `machine.py` 一樣，所以同一顆零件、同一支腳得到同樣的物理結果。

| Arduino | sim.hw | MicroPython |
|---|---|---|
| `pinMode` | 不呼叫（只記模式；只能輸入的腳設成輸出會報錯） | `Pin(id, mode)` |
| `digitalWrite`／`digitalRead` | `pin_write`／`pin_read` | `Pin.value()` |
| `analogWrite`（ESP32 預設 1000 Hz、8 位元，`analogWriteFrequency`／`analogWriteResolution` 可改） | `pwm_write` | `PWM.duty_u16()` |
| `ledcAttach`／`ledcWrite`（3.x 用腳位；2.x 的 `ledcSetup`／`ledcAttachPin` 用通道也可以） | `pwm_write` | `PWM` |
| `Servo.write`／`writeMicroseconds`（50 Hz、544～2400 µs，照 ESP32Servo 預設） | `pwm_write` | `PWM(freq=50)` |
| `analogRead` | 見「限制」 | — |
| `millis`／`micros` | `ticks_us`（不花時間） | `time.ticks_us` |
| `delay`／`delayMicroseconds` | `sleep_us` | `time.sleep_us` |
| `Wire`：`beginTransmission`＋`write(reg)`＋`endTransmission(false)`＋`requestFrom` | `i2c_probe`＋`i2c_read`（合成一次讀取） | `readfrom_mem` |
| `Wire`：`beginTransmission`＋`write(reg)`＋`write(data…)`＋`endTransmission()` | `i2c_probe`＋每個位元組 `i2c_write` | `writeto_mem` |
| `ESP32Encoder.getCount`（`attachFullQuad`／`HalfQuad`／`SingleEdge`） | `encoder` | `Encoder.value`（phases 4／2／1） |
| `pulseIn` | `pulse_us`（逾時回傳 0） | `time_pulse_us` |
| `Serial2.write`／`available`／`read`／`readBytes`（`setTimeout` 毫秒） | `uart_write`／`uart_any`／`uart_read` | `UART` |
| `ledcWrite`／`analogWrite` 的責任比 | `pwm_write(pin, duty ÷ 2^位元 × 65535)` | `duty_u16` |
| `Serial.print`／`println`／`printf`、C 的 `printf` | 印到輸出區（不花時間） | `print` |
| `attachInterrupt` | 見下一節 | （MicroPython 版沒有中斷） |

測試 `test/arduino.test.ts` 的第一個測試把兩種語言各寫一段做同樣事情的程式，記下每一次硬體呼叫的名稱、參數、當時的模擬時間，**逐筆完全一樣**。

## 幾個照實機的細節

- **PWM 責任比是 duty ÷ 2^位元**（arduino-esp32 `esp32-hal-ledc.c`：`max_duty = 1 << resolution`，duty 超過才夾）。所以 8 位元 `ledcWrite(pin, 255)` 是 255/256，`256` 才全開；`analogWrite` 會把最大值（255）對到 max_duty，所以 `analogWrite(255)` 是全開。平衡車範例用 `|u| × 2^11` 寫 duty。
- `ledcChangeFrequency`、`ledcWriteTone`（3.x 腳位與 2.x 通道寫法都一樣）會立刻把新頻率送到腳上（實機會重設計時器）。
- **Serial1／Serial2 預設腳位**照 arduino-esp32 3.x `cores/esp32/HardwareSerial.h`（`CONFIG_IDF_TARGET_ESP32`）：RX1 26、TX1 27、RX2 4、TX2 25。2.x 是 9/10、16/17（9、10 接快閃記憶體）。3.0.0 tag 與 master 都是這組（審查員核對過；2.0.17 是 9/10、16/17）。手臂範例明寫 16、17，不受影響。
- Serial1／Serial2 寫進去的位元組，會在**下一個硬體呼叫之前**送出（`runtime.ts` 在每個會花時間的匯入前呼叫 `__rb_tx_flush`），和實機「寫了就開始傳」一致；中間沒有硬體呼叫的連續 `write` 會併成一次 `uart_write`（模擬時間本來就沒前進）。

## 中斷的限制（介面與 README 都有寫）

真的晶片會立刻打斷程式；這裡在**下一次硬體呼叫結束時**才執行 ISR。程式在兩次硬體呼叫之間做很久的純運算時，中斷會晚到（模擬時間上其實不會晚，因為純運算不花時間；但 ISR 看到的是那次呼叫結束時的狀態）。

- 會產生邊緣的腳：編碼器的 A、B 相（由計數換算出四倍頻的 00→10→11→01）、開關、引擎轉速脈衝。
- 兩次呼叫之間有幾個邊緣就補送幾次（單次最多 20000 個）；ISR 裡讀編碼器的腳會拿到**那個邊緣當時**的電位，所以一般的正交解碼 ISR 數得出正確的數（測試：自己用中斷數的和 `ESP32Encoder` 差不超過 1）。
- ISR 裡讀**觸發中斷的那支腳**（轉速脈衝、開關）也拿到邊緣當時的電位：`RISING` 讀到 1、`FALLING` 讀到 0（測試：引擎轉速腳）。在 ISR 外面讀轉速腳一律是 0，因為模擬只有脈衝數，沒有每一刻的電位；要量轉速請數脈衝（`attachInterrupt` 或 `pulseIn`）。
- `ONLOW`／`ONHIGH`（電位觸發）每次硬體呼叫最多觸發一次；實機只要電位維持就會一直重複觸發（實務上 ISR 裡要先 `detachInterrupt`，不然程式會卡住），這裡不會卡住。
- ISR 裡讀編碼器的腳不另外算時間（實機讀 GPIO 暫存器不到 1 µs）；ISR 裡呼叫其他硬體函式照常花時間，但不會再觸發巢狀中斷。

## 時間

- 每次硬體呼叫的時間沿用控制板的 `callTime`（ESP32 是 40 µs，標成要實機量）。這是 MicroPython 的量級；實機 C++ 的 `digitalWrite` 不到 1 µs，**所以 C++ 的時序是保守的**。為了和 MicroPython 版物理結果一致，先不分開；要分開時在 `boards.ts` 加一個 C++ 專用的呼叫時間，並同步改 `runtime.ts` 的 `callTime`。
- `loop()` 裡完全沒有硬體呼叫時，算一次 `callTime`，空的 `loop` 也會讓時間前進。
- 只讀 `millis()`／`micros()` 空等（`while (millis() - t < 5) {}`）時，連續 100 次讀到同一個時間後每次多算 1 µs，避免卡死。正常程式不會走到這裡，所以不影響對照。

## 範例的對照結果（2026-12-12，種子 1、標稱值）

| | MicroPython | Arduino C++ | 差 | 原因 |
|---|---|---|---|---|
| 平衡車最大傾角 | 19.799° | 19.792° | 0.007° | C++ 版照實機用 11 位元 PWM（ESP32 在 20 kHz 的上限：80 MHz ÷ 20 kHz = 4000 < 2¹²），Python 模擬是 16 位元；責任比最多差 1/2047 |
| 平衡車最大漂移 | 0.33516 m | 0.33526 m | 0.1 mm | 同上 |
| 平衡車最高速度 | 1.1744 m/s | 1.1727 m/s | 0.002 m/s | 同上 |
| 手臂輸出（夾住、溫度、PASS）、峰值電流 | — | — | 完全一樣 | 伺服收到的是整數位置，送出的位置位元組一樣 |
| 手臂各關節 RMS 扭力 | — | — | 最多 1.1%（腕） | MicroPython 的 dict 不照插入順序：`move_all` 的封包裡伺服順序是 4、1、2、3，C++ 版是 1、2、3、4；`settle()` 讀角度的順序也不同，讀取時間差 40 µs 的倍數。這是 MicroPython 的行為，C++ 不去模仿 |

測試的容許值：平衡車取實測差的約 10 倍（傾角 0.1°、漂移 2 mm、速度 0.01 m/s、峰值電流 5%）；手臂輸出要完全一樣、峰值電流 1%、各關節 RMS 扭力 3%。

## 其他限制

- `Stream` 的 `parseInt`／`parseFloat`／`readString`／`readStringUntil` 照 Arduino 核心 `Stream.cpp`：等資料最多 `setTimeout()` 毫秒（每 1 ms 看一次，時間跟著前進），數字讀到非數字就停，後面留在緩衝區（`"12,34"` 兩次 `parseInt` 得 12、34）。`map()` 照 3.x `WMath.cpp`：輸入範圍是 0 時回傳 −1。測試在 `test/arduino.test.ts`。

- **`analogRead`**：模擬器（`sim.hw`）目前沒有 ADC。有 `sim.hw.adc_read(pin)`（回傳 0～1 的比例）時會自動用；沒有時回傳腳位的數位電位（0 或滿刻度，ESP32 是 4095），第一次呼叫時在輸出區印一行提示；介面的「模擬 API」說明與 README 也有寫。
- **`Serial` 收不到輸入**：`Serial.available()` 永遠是 0（輸出區不能打字）。
- **能用的函式庫**：只有上面列的標頭。只用 `Wire` 的感測器函式庫（純 C++）可以把原始碼貼進程式裡用；直接碰暫存器的不行。`#include` 找不到時錯誤訊息會列出能用的標頭。
- **C++ 語法上色**：專案沒有 `@codemirror/lang-cpp`，自己用 `@codemirror/view` 的裝飾寫了一個小的（`src/arduino/editor.ts`，用正規式切片段，顏色照 One Dark；錯誤行用整行淡紅底＋左邊粗線，滑過看訊息）。沒用 `StreamLanguage`／`@codemirror/lint`，原因見上面「首頁大小」。要換成正式套件（MIT，約 30 KB，含 Lezer 文法、縮排、摺疊）**請使用者決定**；換了只要改 `cpp()`，錯誤標記可以改用 `@codemirror/lint`（都在動態載入的檔案裡，不影響首頁）。
- **板子**：只有 ESP32。`boards.ts` 已經有 Uno、Pico 的欄位（`supported: false`），要做時：Uno 的 PWM 頻率每支腳不同（5、6 是 980 Hz，其他 490 Hz）、5 V 邏輯、2 KB 記憶體；Pico 的 PWM 兩支腳共用頻率。
- **YoWASP clang 沒有 AVR／ARM 後端**，所以不能在瀏覽器產生真的韌體；要跑真韌體見 controllers.md 第 3 步。
- **不支援**：例外（`-fno-exceptions`）、RTTI、執行緒、FreeRTOS 的 `xTaskCreate`、Wi-Fi、`EEPROM`／`Preferences`。
- **記憶體**：WASM 的記憶體不受 ESP32 的 520 KB 限制，`new` 很大的陣列在模擬裡會成功。
- **手機與慢網路**：104 MB 不友善；第一次下載前標題列會先寫大小。
