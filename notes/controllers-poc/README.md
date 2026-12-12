# 控制器可行性驗證（只驗證，不是產品程式碼）

三個 Node 腳本，配合 `notes/handoff/controllers.md`。**套件不裝進專案**：在專案外另開一個資料夾安裝，再用環境變數 `POC_MODULES` 指向那裡的 `node_modules`。

```powershell
mkdir C:\temp\rb-poc; cd C:\temp\rb-poc; npm init -y; npm i avr8js@0.21.1 rp2040js@1.4.3 @yowasp/clang@22.0.0-git20695-13
$env:POC_MODULES = "C:\temp\rb-poc\node_modules"
```

| 腳本 | 驗證什麼 | 需要 | 2026-12-12 在這台電腦的結果（Node 24） |
|---|---|---|---|
| `avr8js-lockstep.mjs` | 真的 ATmega328P 機器碼（手寫：Timer0 快速 PWM 在 PD6、迴圈翻轉 PB5），每 100 µs 停一次讓物理走一步 | avr8js（約 0.4 MB） | 模擬 1 秒花 0.47～0.84 秒（約即時的 1.2～2.1 倍）；PWM 責任比量到 0.2500（資料手冊公式 (OCR0A+1)/256 = 0.2539，差 1 個時脈，未查是 avr8js 還是量法） |
| `rp2040js-micropython.mjs <韌體.uf2> <bootrom.mjs>` | 官方 MicroPython Pico 韌體整個跑在模擬 RP2040 上；開 PWM、做一段忙碌運算、`sleep_ms(200)`，全部用模擬時鐘 | rp2040js（約 0.86 MB）、Pico bootrom、MicroPython Pico 韌體（約 0.64 MB） | 開機到提示字元 11 ms 模擬時間；忙碌段約即時的 0.33～0.85 倍；`sleep_ms(200)` 量到 200049 µs；**兩次執行的 busy_us 都是 31725，完全一樣**（時間只由模擬推進、可重現） |
| `arduino-api-wasm.mjs` | Arduino 寫法（setup/loop、analogWrite、delay、millis、attachInterrupt）用瀏覽器版 clang 編成 WASM，硬體呼叫推進一個簡化的馬達加編碼器模型 | @yowasp/clang（首次下載約 104 MB） | 編譯 2.9～4.8 秒（含載入編譯器）；產出 1190 位元組；模擬 2 秒用 21 ms；中斷在下一次硬體呼叫時送進去 |

rp2040js 腳本需要的兩個檔：

- bootrom：<https://raw.githubusercontent.com/wokwi/rp2040js/main/demo/bootrom.ts> 存成 `bootrom.mjs`（內容就是合法的 JS）。來源是 Raspberry Pi 的 pico-bootrom B1。
- 韌體：<https://micropython.org/resources/firmware/RPI_PICO-20230426-v1.20.0.uf2>（rp2040js 範例用的版本；新版未測）。

```powershell
node arduino-api-wasm.mjs
node avr8js-lockstep.mjs
node rp2040js-micropython.mjs C:\temp\rb-poc\RPI_PICO-20230426-v1.20.0.uf2 C:\temp\rb-poc\bootrom.mjs
```

沒測的：加上 MuJoCo 之後的整體速度、瀏覽器裡（不是 Node）的速度與下載時間、YoWASP clang 在瀏覽器的實際載入時間。
