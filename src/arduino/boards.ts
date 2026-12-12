/**
 * Arduino 板子設定。現在只有 ESP32 可以用；Uno、Pico 先留介面（supported: false）。
 * 數值來源寫在旁邊；「每次硬體呼叫的時間」沿用模擬器的 callTime（假設，要用實機量）。
 */
export interface Board {
  id: 'esp32' | 'uno' | 'pico';
  name: string;
  supported: boolean;
  /** 能用的 GPIO */
  pins: readonly number[];
  /** 只能當輸入的腳 */
  inputOnly: readonly number[];
  /** 能讀類比的腳 */
  adc: readonly number[];
  /** analogWrite 預設頻率（Hz）與位元數 */
  pwmFreq: number; pwmBits: number;
  /** analogRead 預設位元數 */
  adcBits: number;
  /** Wire 預設腳位 */
  sda: number; scl: number;
  /** Serial1、Serial2 預設腳位 */
  rx1: number; tx1: number; rx2: number; tx2: number;
  /** 傳給 clang 的 -D */
  defines: readonly string[];
  note: string;
}

const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

export const BOARDS: Record<Board['id'], Board> = {
  esp32: {
    id: 'esp32', name: 'ESP32（Arduino core 3.x）', supported: true,
    // ESP32-WROOM-32：GPIO 6～11 接快閃記憶體不能用；34～39 只能輸入（ESP32 技術規格書 2.2 節）
    pins: [...range(0, 5), ...range(12, 19), 21, 22, 23, 25, 26, 27, ...range(32, 39)],
    inputOnly: range(34, 39),
    // ADC1：32～39；ADC2：0、2、4、12～15、25～27（開 Wi-Fi 時 ADC2 不能用）
    adc: [0, 2, 4, 12, 13, 14, 15, 25, 26, 27, ...range(32, 39)],
    // Arduino-ESP32 3.x：analogWrite 預設 1000 Hz、8 位元；analogRead 預設 12 位元
    pwmFreq: 1000, pwmBits: 8, adcBits: 12,
    sda: 21, scl: 22, rx1: 26, tx1: 27, rx2: 4, tx2: 25, // arduino-esp32 3.x HardwareSerial.h（ESP32）的預設；2.x 是 9/10、16/17，9、10 接快閃記憶體
    defines: ['ARDUINO=10819', 'ESP32', 'ARDUINO_ARCH_ESP32', 'ARDUINO_ESP32_DEV'],
    note: 'Arduino-ESP32 的寫法，腳位與 MicroPython 版的 ESP32 相同。',
  },
  uno: {
    id: 'uno', name: 'Arduino Uno（之後）', supported: false,
    pins: range(0, 19), inputOnly: [], adc: range(14, 19),
    // 腳 5、6 是 980 Hz，其他 PWM 腳 490 Hz；要做時改成每支腳不同
    pwmFreq: 490, pwmBits: 8, adcBits: 10,
    sda: 18, scl: 19, rx1: 0, tx1: 1, rx2: -1, tx2: -1,
    defines: ['ARDUINO=10819', 'ARDUINO_AVR_UNO', 'ARDUINO_ARCH_AVR', 'LED_BUILTIN=13'],
    note: '還沒做：要改每支腳的 PWM 頻率、5 V 邏輯、2 KB 記憶體限制。',
  },
  pico: {
    id: 'pico', name: 'Raspberry Pi Pico（之後）', supported: false,
    pins: range(0, 28), inputOnly: [], adc: [26, 27, 28],
    pwmFreq: 1000, pwmBits: 8, adcBits: 10,
    sda: 4, scl: 5, rx1: 1, tx1: 0, rx2: 9, tx2: 8,
    defines: ['ARDUINO=10819', 'ARDUINO_ARCH_RP2040', 'ARDUINO_RASPBERRY_PI_PICO', 'LED_BUILTIN=25'],
    note: '還沒做：要改成 arduino-pico 的腳位與 PWM 切片（兩支腳共用頻率）。',
  },
};

/** 給 clang 的 -D 參數 */
export function boardFlags(b: Board) {
  return [...b.defines, `RB_PWM_FREQ=${b.pwmFreq}`, `RB_PWM_BITS=${b.pwmBits}`, `RB_ADC_BITS=${b.adcBits}`, `RB_SDA=${b.sda}`, `RB_SCL=${b.scl}`, `RB_RX1=${b.rx1}`, `RB_TX1=${b.tx1}`, `RB_RX2=${b.rx2}`, `RB_TX2=${b.tx2}`].map((d) => `-D${d}`);
}
