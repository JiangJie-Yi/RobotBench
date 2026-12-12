# 支援 ESP32 加 MicroPython 以外的控制器：評估

2026-12-12。只讀了程式，沒改任何產品檔。驗證腳本在 `notes/controllers-poc/`（說明在該資料夾的 README）。

## 結論（先看這裡）

**要做，但分兩種「模式」，照這個順序：**

1. **先做「板子設定檔」，不加任何套件**：把現在寫死的 ESP32 改成一份設定（腳位表、哪些腳能做什麼、每次硬體呼叫花多少時間、`machine` 模組的寫法差異）。用同一個 MicroPython WASM 就能加上 **Raspberry Pi Pico（MicroPython）** 和 **STM32（MicroPython，`pyb`／`machine`）**，也能加上「樹莓派 Python」的簡化版（在 MicroPython 上提供 `RPi.GPIO`、`gpiozero` 最常用的部分）。工作量小，真實度跟現在的 ESP32 一樣（模擬 API，不是跑真韌體）。
2. **第二步做 Arduino C++（模擬 API）**：使用者寫的 `.ino` 用瀏覽器版 clang 編成 WASM，`digitalWrite`、`analogWrite`、`delay`、`millis`、`Serial`、`Wire`、`attachInterrupt` 由模擬器提供，時間跟現在一樣由硬體呼叫推進。一套就能涵蓋 Uno／Nano／Mega、ESP32 Arduino、Teensy、STM32duino（換設定檔即可）。已驗證可行（見 PoC 3）。**要使用者同意：新增 `@yowasp/clang`（ISC 授權，第一次打開 C++ 功能要下載約 104 MB，之後瀏覽器快取）。**
3. **第三步（選做）做「真韌體模式」**：Raspberry Pi Pico 用 **rp2040js**、Arduino Uno 用 **avr8js**（都是 MIT 授權，各不到 1 MB）。跑的是真正的機器碼，PWM、計時器、中斷、UART、I2C 都是暫存器層級，時間可以一個時脈一個時脈對齊物理，而且每次結果完全一樣（PoC 1、2 已驗證）。程式可以用使用者自己在 Arduino IDE 匯出的 `.hex`／`.uf2`，所以不必在瀏覽器裡放編譯器；Pico 的 MicroPython 則直接用官方韌體。**要使用者同意：新增 avr8js、rp2040js 兩個套件，另外放 Pico bootrom（約 16 KB）與 MicroPython Pico 韌體（約 0.64 MB）兩個檔。**

**不建議做**：在瀏覽器裡模擬整台樹莓派 Linux、ESP32 的真韌體（QEMU）、STM32 的真韌體、ROS 2 本體。理由在後面各節。整合 Velxio 也不建議，因為它是 AGPLv3，整合進來 RobotBench 就得用同樣授權公開原始碼，或另外買商業授權（[Velxio LICENSE](https://raw.githubusercontent.com/davidmonterocrespo24/velxio/master/LICENSE)）。

**多顆控制器要先處理的架構問題**（不管選哪種控制器都會碰到）：現在是「Python 程式呼叫 `sleep_us` → 物理往前走」，等於程式在推時間（`src/core/sim.ts` 的 `hw.sleep_us` 直接 `advance`）。兩顆以上控制器時，不能讓每顆都自己推時間，要改成「物理推時間，每顆控制器跑到它下一次要等的時間點」。真韌體模擬器（avr8js、rp2040js）天生可以「跑 N 個時脈就停」，很好接；MicroPython WASM 與編好的 Arduino WASM 是同步呼叫、中途停不下來，要把每顆控制器放進自己的 Worker，硬體呼叫時用 `SharedArrayBuffer` 加 `Atomics.wait` 等物理那邊走到時間（`src/worker.ts` 已經在用這兩樣）。另一個方法 JSPI 可以讓 WASM 暫停，但 Safari 還不支援（[caniuse](https://caniuse.com/wf-wasm-jspi)），不建議依賴。

## 一張表比較

「API 模擬」＝程式呼叫的函式由模擬器實作，晶片本身不模擬（現在的 ESP32 就是這樣）。「真韌體」＝模擬晶片指令與周邊暫存器，跑真正燒進板子的同一份二進位檔。

| 選項 | 在瀏覽器裡怎麼跑 | 新增下載 | 時間能否由模擬推進 | 真實度 | 實板價格 | 工作量 | 建議 |
|---|---|---|---|---|---|---|---|
| ESP32 + MicroPython（現況） | MicroPython 官方 WASM，`machine` 由模擬器提供 | 0（已在用，`micropython.wasm` 450 KB） | 可，呼叫才前進 | API 模擬 | 約 10 美元（[DigiKey](https://www.digikey.com/en/products/detail/espressif-systems/ESP32-DEVKITC-32E/12091810)） | — | 保留 |
| Pico + MicroPython（API 模擬） | 同上，換設定檔 | 0 | 可 | API 模擬 | 4 美元起（[Raspberry Pi](https://www.raspberrypi.com/products/raspberry-pi-pico/)） | 小 | **第 1 步** |
| STM32 + MicroPython（API 模擬） | 同上，加 `pyb` 的 Pin、Timer 通道 PWM、ADC | 0 | 可 | API 模擬 | 未查到（ST 官網逾時） | 小～中 | **第 1 步** |
| 樹莓派 Linux + Python（簡化） | MicroPython 上提供 `RPi.GPIO`／`gpiozero` 常用部分 | 0 | 可，另加 Linux 排程抖動模型 | API 模擬，抖動是假設 | Pi 5 16GB 305 美元（[Raspberry Pi](https://www.raspberrypi.com/products/raspberry-pi-5/)，頁面只列這個價） | 小～中 | **第 1 步** |
| 樹莓派 Linux + 完整 CPython | Pyodide | npm 套件 13.9 MB，完整發行 200 MB 以上（[Pyodide](https://pyodide.org/en/stable/usage/downloading-and-deploying.html)） | 可（Python 呼叫 JS 是同步的，[Pyodide 型別轉換](https://pyodide.org/en/stable/usage/type-conversions.html)） | API 模擬 | 同上 | 中 | 有人要 numpy 再做 |
| Arduino C++（API 模擬） | 瀏覽器版 clang 編成 WASM，Arduino 函式由模擬器提供 | 約 104 MB（`@yowasp/clang`） | 可 | API 模擬；中斷只在下一次硬體呼叫時觸發 | Uno R3 約 27.5 美元（[Walmart 標價](https://www.walmart.com/ip/Arduino-Uno-Rev3-Microcontroller-Programmable-Development-Board/133534784)，官方商店未取得）；Teensy 4.1 約 29.6 美元（[SparkFun 搜尋結果](https://sparkfun.com/categories/2)） | 中～大 | **第 2 步** |
| Arduino Uno 真韌體 | avr8js 跑使用者上傳的 `.hex` | 約 0.4 MB | 可，逐時脈 | 真韌體 | 同上 | 中 | 第 3 步 |
| Pico 真韌體（MicroPython／C SDK／arduino-pico） | rp2040js | 約 0.86 MB + bootrom + 韌體 | 可，逐時脈 | 真韌體 | 4 美元起 | 中～大 | 第 3 步 |
| ESP32 真韌體 | 只有 QEMU，要後端伺服器 | 伺服器 | 未查到逐步對時的方法 | 真韌體但缺 GPIO 矩陣、I2C、ADC | — | 很大 | 不做 |
| STM32 HAL C | 沒有可用的瀏覽器模擬器；API 模擬要重做龐大的 HAL | — | — | — | — | 很大 | 不做，改走 STM32duino |
| micro-ROS／ROS 2 | ROS 2 本體跑不進瀏覽器 | — | — | — | — | 很大 | 之後考慮外接橋接 |

## 各選項細節

### 1. Raspberry Pi Pico（RP2040）

- **API 模擬（第 1 步）**：Pico 的 MicroPython 也用 `machine.Pin`、`PWM`、`I2C`、`UART`，跟現在的 `src/programs/machine.py` 幾乎一樣，主要差在腳位編號（GP0～GP28）、哪些腳能做 ADC（GP26～29）、PWM 切片（兩支腳共用頻率）。換設定檔即可。
- **真韌體（第 3 步）**：rp2040js（MIT，npm 1.4.3，解壓 0.86 MB，[GitHub](https://github.com/wokwi/rp2040js)，[npm](https://npmjs.com/package/rp2040js)）。官方說明「It blinks, runs Arduino code, and even the MicroPython REPL」。周邊有 GPIO、PWM、ADC、UART、I2C、SPI、PIO、DMA、USB（看套件裡的 `dist/esm/peripherals` 目錄；Velxio 文件也列了 30 支 GPIO、兩組 UART、12 位元 ADC、I2C、SPI、任一腳 PWM，[Velxio README](https://github.com/davidmonterocrespo24/velxio)）。限制：快閃記憶體寫入還沒做，所以檔案系統唯讀（[rp2040js README](https://github.com/wokwi/rp2040js)）；只支援 RP2040，不支援 Pico 2 的 RP2350（Wokwi 的 Pico 2 用的是另一個模擬器，[Wokwi 文件](https://docs.wokwi.com/parts/board-pi-pico-2)）。
- **時間**：時鐘是軟體的（`SimulationClock`，單位奈秒），主機可以自己決定跑多少。PoC 2 每 100 µs 停一次，跑官方 MicroPython v1.20 韌體：開機 11 ms 模擬時間；`sleep_ms(200)` 量到 200049 µs；同一段運算兩次都量到 31725 µs，**完全可重現**。速度是即時的 0.33～0.85 倍（Node，還沒加 MuJoCo），批次公差模擬會比現在慢。
- **注意**：rp2040js 是指令層級，不一定逐時脈精準（例如快閃記憶體快取未命中的等待），所以「運算花多久」不能當成實機數字。**未驗證**，要用實機比對。
- **C 程式**：瀏覽器裡沒有 ARM 編譯器可用，請使用者用 Pico SDK 或 Arduino IDE 自己編好上傳 `.uf2`。

### 2. STM32

- **MicroPython（第 1 步）**：官方 stm32 移植版的寫法以 `pyb` 為主，腳位名稱像 `'X1'`，PWM 是「計時器通道」：`Timer(2, freq=1000)` 再 `tim.channel(1, Timer.PWM, pin=p)`（[pyboard 快速參考](https://docs.micropython.org/en/latest/pyboard/quickref.html)）。所以要另寫一份 `pyb.py`，不能只改腳位表。`machine` 模組的類別列表見 [machine 文件](https://docs.micropython.org/en/latest/library/machine.html)，但文件沒說 stm32 版有沒有 `machine.PWM`，**未確認**。
- **HAL C 真韌體**：瀏覽器裡沒有可用的 STM32 模擬器。QEMU 只支援少數 STM32 板，Velxio 的 STM32 也是在後端跑 QEMU，而且「需要授權的模擬器檔案與數 GB 的開機映像」（[Velxio README](https://github.com/davidmonterocrespo24/velxio)）。不建議。
- **建議**：要寫 C 的 STM32 使用者，走第 2 步的 Arduino 路線（STM32duino 的 API 與 Arduino 相同），設定檔換成 STM32 的腳位與周邊。

### 3. Arduino C++

三條路：

| 做法 | 編譯在哪 | 真實度 | 問題 |
|---|---|---|---|
| A. API 模擬：clang 編成 WASM | 瀏覽器 | API 模擬 | 下載 104 MB；中斷在呼叫之間觸發 |
| B. avr8js 真韌體：使用者上傳 `.hex` | 使用者自己的 Arduino IDE（「匯出已編譯的二進位檔」） | 真韌體 | 只有 AVR；使用者要多一個步驟 |
| C. 後端編譯伺服器（arduino-cli） | 伺服器 | 看模擬器 | 失去「只靠瀏覽器」；arduino-cli 是 GPL-3.0（[GitHub](https://github.com/arduino/arduino-cli)）；Velxio 首次編 ESP32 要 5～7 分鐘（[Velxio 入門](https://raw.githubusercontent.com/davidmonterocrespo24/velxio/master/docs/getting-started.md)） |

- **A 的細節（PoC 3）**：`@yowasp/clang` 22（clang 22.1.6，npm 套件 ISC 授權，解壓 104 MB，[socket.dev](https://socket.dev/npm/package/@yowasp/clang)，版本與大小來自 `npm view`，[YoWASP](https://yowasp.org/)）。在 Node 編一個 Arduino 小程式（setup/loop、analogWrite、millis、attachInterrupt）花 2.9～4.8 秒（含載入編譯器），產出 1190 位元組；跑 2 秒模擬只要 21 ms。另一個選項 browsercc（MIT，clang.wasm 43 MB + lld.wasm 23 MB + sysroot 29 MB，只能輸出 WASM，[GitHub](https://github.com/BertalanD/browsercc)），只有 10 次提交，比較不成熟。
- **A 的限制**：
  - **YoWASP clang 沒有 AVR 後端**（實測 `--target=avr` 回報「No available targets are compatible with triple "avr"」），所以不能在瀏覽器把 `.ino` 編成 Uno 的機器碼，A 只能做 API 模擬。
  - 中斷：程式在兩次硬體呼叫之間是「零時間」，`attachInterrupt` 的函式要等到下一次硬體呼叫才執行。長時間純運算時中斷會晚到。這跟現在 ESP32 的做法一樣，要在介面上寫明。
  - 要自己實作 Arduino 核心常用的部分（`Serial`、`Wire`、`Servo`、`analogRead` 等）。函式庫（例如 MPU6050 函式庫）若只用 `Wire`，可以直接編；直接碰暫存器的函式庫不能用。
- **B 的細節（PoC 1）**：avr8js（MIT，npm 0.21.1，解壓 0.4 MB，[GitHub](https://github.com/wokwi/avr8js)，[npm](https://npmjs.com/package/avr8js)）。它本身只有 CPU 核心，周邊與外部電路要主機自己接（[avr8js README](https://github.com/wokwi/avr8js)）；套件裡另外提供計時器、GPIO、USART、TWI（I2C）、SPI、ADC 等模組（Velxio 列出 Timer0/1/2、USART、ADC、SPI、I2C，[Velxio README](https://github.com/davidmonterocrespo24/velxio)）。PoC 1 跑手寫的 ATmega328P 機器碼：模擬 1 秒花 0.47～0.84 秒（即時的 1.2～2.1 倍）；PWM 責任比量到 0.2500，資料手冊公式算出 0.2539，差 1 個時脈，**原因未查**。
- **ESP32 Arduino core**：只能走 A（API 模擬，換 ESP32 設定檔與 `ledcWrite` 等函式）。真韌體要 QEMU，見下一節。

### 4. ESP32 真韌體（不建議）

- Espressif 的 QEMU 分支（GPL-2.0）只模擬 UART、計時器、中斷矩陣、快閃記憶體等，**沒有 GPIO 矩陣、I2C、RMT、Wi-Fi**，ADC 沒列；LEDC PWM 只有 ESP32 有；Espressif 也說不提供 QEMU 支援（[esp-toolchain-docs QEMU](https://github.com/espressif/esp-toolchain-docs/blob/main/qemu/README.md)）。
- QEMU 編成 WASM（qemu-wasm）還是實驗性質（[ktock/qemu-wasm](https://github.com/ktock/qemu-wasm)）。
- Velxio 的 ESP32 在後端跑 QEMU，周邊是它自己補的（[Espressif 部落格](https://developer.espressif.com/blog/2026/07/velxio-browser-based-esp32-simulation/)）；它說瀏覽器版的 ESP32 模擬器還在驗證中。
- Wokwi 的 ESP32 模擬器不開源；免費給個人用，商用要付費；CI 在雲端跑，免費版每 30 天 50 分鐘（[Wokwi 文件](https://docs.wokwi.com/)、[Wokwi CI](https://docs.wokwi.com/wokwi-ci/getting-started)）。它預設把 CPU 限制在約 8 MHz（[Wokwi ESP32](https://docs.wokwi.com/guides/esp32)），也不能讓我們的物理去推它的時間。

### 5. 樹莓派

- **Linux 全系統模擬（不建議）**：Velxio 的 Pi 3 是後端 QEMU 開完整 Raspberry Pi OS，要 5 秒以上（[Velxio 入門](https://raw.githubusercontent.com/davidmonterocrespo24/velxio/master/docs/getting-started.md)），開機映像數 GB（[Velxio README](https://github.com/davidmonterocrespo24/velxio)）。瀏覽器裡做不到。
- **第 1 步做法**：在 MicroPython 上提供 `RPi.GPIO` 與 `gpiozero` 常用的部分（LED、Button、Motor、PWMOutputDevice、DistanceSensor）。多數入門機器人程式夠用。
- **Pyodide（有需求再做）**：MPL-2.0（[Pyodide 簡介](https://pyodide.org/en/stable/project/about.html)），npm 13.9 MB。Python 呼叫 JS 函式是同步的，回傳值直接拿到，所以 `time.sleep` 可以用跟現在一樣的方法接到模擬時間（[型別轉換](https://pyodide.org/en/stable/usage/type-conversions.html)）。執行緒不能用（[WASM 限制](https://pyodide.org/en/stable/usage/wasm-constraints.html)），用 `threading` 的程式會壞。
- **真實度要另外寫明**：Linux 不是即時系統，軟體 PWM 與 `sleep` 會有抖動。這要加一個「延遲分布」模型，數值目前沒有來源，**必須標成假設，等實機量測**。

### 6. 其他

- **Teensy 4.x**：沒找到瀏覽器裡的模擬器，只能走 Arduino API 模擬（設定檔）。在 micro-ROS 社群常見（[micro_ros_arduino](https://github.com/gbr1/micro_ros_arduino) 列 Teensy 4.1 為支援）。
- **micro-ROS／ROS 2**：micro-ROS 官方支援 STM32、ESP32 等（[micro-ROS 硬體](https://micro.ros.org/docs/overview/hardware)），但要搭配跑 ROS 2 的電腦。瀏覽器裡跑不了 ROS 2。之後可以考慮讓模擬器透過 WebSocket（rosbridge）當成一台「虛擬機器人」接到使用者真的 ROS 2；這是另一個題目，本報告沒評估細節。

## 量產與使用者價值

以下是經驗判斷，**沒有找到調查資料佐證**，請當參考：

- 量產產品多半是自己畫電路板、直接用晶片（STM32、ESP32、RP2040），很少把 Arduino Uno 這種開發板放進產品。所以「API 模擬加上正確的腳位與周邊限制」對量產參考的價值，比「能跑 Uno 真韌體」高。
- 創客最常用的是 Arduino（C++）、ESP32、Pico。Arduino C++ 是目前最大的缺口，所以排第 2 步。
- 較大的機器人常是「一顆 Linux 電腦（樹莓派等）＋一或多顆微控制器」，這正好接上主工作階段在做的多顆控制器與 UART／CAN。

## 真實度一覽

| | API 模擬（MicroPython、Arduino WASM、Pyodide） | 真韌體（avr8js、rp2040js） |
|---|---|---|
| 腳位 | 依設定檔檢查（例如只能輸入的腳、能做 ADC 的腳） | 晶片真正的腳位功能選擇 |
| PWM | 記下頻率與責任比，直接給馬達模型 | 計時器暫存器真的在數，波形到時脈 |
| 計時器 | 由硬體呼叫推進的時間 | 真的計時器周邊 |
| 中斷 | 下一次硬體呼叫時才送（MicroPython 現在沒有中斷） | 在對的時脈觸發 |
| ADC | 回傳模擬電壓換算的數字 | 走 ADC 周邊暫存器，主機給電壓 |
| 通訊 | 位元組層級，傳輸時間用鮑率計算（現在的 UART 就是這樣） | UART、I2C 周邊真的在跑，外部裝置（IMU、伺服）要寫成匯流排上的裝置 |
| 運算時間 | 每次呼叫用一個固定時間（現在 ESP32 是 40 µs，標成要實機量） | 由指令數決定，但模擬器不一定逐時脈精準 |

所有板子的「每次硬體呼叫時間」都沒有來源，必須標成「假設，要用實機量」，跟現在 ESP32 的 `callTime` 一樣。

## 要使用者決定或同意的

1. 第 1 步：**不用新增任何套件**，可以直接做。
2. 第 2 步：新增 `@yowasp/clang`（ISC，LLVM 本身是 Apache-2.0 加 LLVM 例外），第一次用 C++ 時下載約 104 MB。建議只在使用者選了 Arduino 控制器時才下載，並先跳出提示說明大小。
3. 第 3 步：新增 `avr8js`、`rp2040js`（都是 MIT），另外放 Pico bootrom（來自 Raspberry Pi 的 pico-bootrom，授權**未確認**）與 MicroPython Pico 韌體（MicroPython 是 MIT）。
4. 不要整合 Velxio（AGPLv3）或 QEMU（GPL-2.0）進前端。

## 建議的順序與工作量（粗估）

1. 時間模型改成「物理推時間、每顆控制器各自等」：每顆控制器一個 Worker，加上 `Atomics.wait`。這是多顆控制器的前提，跟主工作階段的 UART／CAN 一起做。
2. 板子設定檔加上 Pico、STM32、樹莓派簡化版（`pyb.py`、`RPi/GPIO.py`、`gpiozero.py`），以及每塊板子的限制說明。
3. Arduino API 模擬：WASM 編譯、Arduino 核心常用函式、`Serial`、`Wire`、`Servo`；中斷在呼叫之間觸發這點要寫清楚。
4. 真韌體模式：先做 Pico（rp2040js 加官方 MicroPython 韌體，不必編譯器），再做 Uno（avr8js 加上傳 `.hex`）。IMU、編碼器、伺服要改寫成匯流排或腳位上的裝置；編碼器邊緣可能比 100 µs 的物理步還密，要在步與步之間插值。

風險：

- 真韌體模式比即時慢（Pico 約 0.33～0.85 倍），批次公差模擬會變慢。
- MuJoCo 加上模擬器後的整體速度，以及瀏覽器裡（不是 Node）的數字，都還沒測。
- 104 MB 的編譯器對手機與慢網路不友善。

## 驗證腳本

在 `notes/controllers-poc/`，執行方法與完整數字見該資料夾的 README.md：

- `avr8js-lockstep.mjs`：ATmega328P 真機器碼，每 100 µs 對時一次，量 PWM。
- `rp2040js-micropython.mjs`：官方 MicroPython Pico 韌體跑在 rp2040js，時間完全由模擬推進，兩次結果一樣。
- `arduino-api-wasm.mjs`：Arduino 寫法用瀏覽器版 clang 編成 WASM，硬體呼叫推進一個馬達模型，含中斷。
