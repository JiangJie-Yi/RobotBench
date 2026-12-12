// RobotBench 的 Arduino 核心（模擬 API）。
// 這不是真的晶片韌體：函式由模擬器實作，每次硬體呼叫讓物理往前走一小段時間。
// 純運算（兩次硬體呼叫之間）在模擬裡不花時間，所以 setup／loop 跑多快不代表實機速度。
// 板子的數值（腳位、PWM 頻率、ADC 位元）由編譯時的 -D 參數決定，見 src/arduino/boards.ts。
#pragma once
#include <stdint.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <stdarg.h>
#include <math.h>
#include <type_traits>
#include "rb_hw.h"

#ifndef RB_PWM_FREQ
#define RB_PWM_FREQ 1000
#endif
#ifndef RB_PWM_BITS
#define RB_PWM_BITS 8
#endif
#ifndef RB_ADC_BITS
#define RB_ADC_BITS 12
#endif
#ifndef RB_SDA
#define RB_SDA 21
#endif
#ifndef RB_SCL
#define RB_SCL 22
#endif

typedef bool boolean;
typedef uint8_t byte;
typedef uint16_t word;

#define HIGH 0x1
#define LOW 0x0
#define INPUT 0x01
#define OUTPUT 0x03
#define PULLUP 0x04
#define INPUT_PULLUP 0x05
#define PULLDOWN 0x08
#define INPUT_PULLDOWN 0x09
#define OPEN_DRAIN 0x10
#define OUTPUT_OPEN_DRAIN 0x13
#define RISING 0x01
#define FALLING 0x02
#define CHANGE 0x03
#define ONLOW 0x04
#define ONHIGH 0x05
#define DEC 10
#define HEX 16
#define OCT 8
#define BIN 2
#define LSBFIRST 0
#define MSBFIRST 1
#ifndef LED_BUILTIN
#define LED_BUILTIN 2
#endif

#define PI 3.1415926535897932384626433832795
#define HALF_PI 1.5707963267948966192313216916398
#define TWO_PI 6.283185307179586476925286766559
#define DEG_TO_RAD 0.017453292519943295769236907684886
#define RAD_TO_DEG 57.295779513082320876798154814105
#define EULER 2.718281828459045235360287471352

#define radians(deg) ((deg) * DEG_TO_RAD)
#define degrees(rad) ((rad) * RAD_TO_DEG)
#define sq(x) ((x) * (x))
#define lowByte(w) ((uint8_t)((w) & 0xff))
#define highByte(w) ((uint8_t)((w) >> 8))
#define bitRead(value, bit) (((value) >> (bit)) & 0x01)
#define bitSet(value, bit) ((value) |= (1UL << (bit)))
#define bitClear(value, bit) ((value) &= ~(1UL << (bit)))
#define bitWrite(value, bit, b) ((b) ? bitSet(value, bit) : bitClear(value, bit))
#define bit(b) (1UL << (b))
#define F(s) (s)
#define PROGMEM
#define IRAM_ATTR
#define ARDUINO_ISR_ATTR
#define digitalPinToInterrupt(p) (p)
#define interrupts()
#define noInterrupts()

template <class A, class B> inline typename std::common_type<A, B>::type min(A a, B b) { return b < a ? b : a; }
template <class A, class B> inline typename std::common_type<A, B>::type max(A a, B b) { return a < b ? b : a; }
template <class T, class L, class H> inline T constrain(T x, L lo, H hi) { return x < lo ? (T)lo : x > hi ? (T)hi : x; }
// 照 arduino-esp32 3.x cores/esp32/WMath.cpp：輸入範圍是 0 時回傳 −1（實機另外印一行 log_e，預設除錯等級看不到）
inline long map(long x, long in_min, long in_max, long out_min, long out_max) {
  const long run = in_max - in_min;
  if (run == 0) return -1;
  return (x - in_min) * (out_max - out_min) / run + out_min;
}

void setup();
void loop();

// ── 時間（由硬體呼叫推進的模擬時間）
inline unsigned long micros() { return (unsigned long)(uint64_t)__rb_ticks_us(); }
inline unsigned long millis() { return (unsigned long)((uint64_t)__rb_ticks_us() / 1000); }
inline void delayMicroseconds(unsigned int us) { __rb_sleep_us(us); }
inline void delay(unsigned long ms) { __rb_sleep_us((double)ms * 1000.0); }
inline void yield() { __rb_sleep_us(0); }

// ── 數位與類比腳位
inline void pinMode(uint8_t pin, uint8_t mode) { __rb_pin_mode(pin, mode); }
inline void digitalWrite(uint8_t pin, uint8_t val) { __rb_pin_write(pin, val ? 1 : 0); }
inline int digitalRead(uint8_t pin) { return __rb_pin_read(pin); }

namespace __rb {
extern int analogBits, analogReadBitsN;
extern double analogFreq;
}
inline void analogWriteResolution(uint8_t bits) { __rb::analogBits = bits; }
inline void analogWriteFrequency(uint32_t freq) { __rb::analogFreq = freq; }
inline void analogWriteFrequency(uint8_t, uint32_t freq) { __rb::analogFreq = freq; }
/** 依板子：ESP32 預設 1000 Hz、8 位元（Arduino-ESP32 3.x） */
inline void analogWrite(uint8_t pin, int value) {
  // esp32-hal-ledc.c：責任比 = duty ÷ 2^位元；analogWrite 把最大值（2^位元 − 1）對到 2^位元，所以 255 是全開
  const double max = (double)(1UL << __rb::analogBits);
  double v = value < 0 ? 0 : value >= max - 1 ? max : value;
  __rb_pwm_write(pin, v * 65535.0 / max, __rb::analogFreq);
}
inline void analogReadResolution(uint8_t bits) { __rb::analogReadBitsN = bits; }
inline void analogSetAttenuation(int) {}
inline void analogSetPinAttenuation(uint8_t, int) {}
inline int analogRead(uint8_t pin) { return __rb_adc_read(pin, __rb::analogReadBitsN); }
inline unsigned long pulseIn(uint8_t pin, uint8_t state, unsigned long timeout = 1000000UL) {
  long r = __rb_pulse_us(pin, state, (long)timeout);
  return r < 0 ? 0 : (unsigned long)r;
}

// ── 中斷：真的晶片會立刻打斷程式；這裡在「下一次硬體呼叫」時才執行（見 notes/handoff/arduino.md）
typedef void (*voidFuncPtr)(void);
typedef void (*voidFuncPtrArg)(void*);
void attachInterrupt(uint8_t pin, voidFuncPtr fn, int mode);
void attachInterruptArg(uint8_t pin, voidFuncPtrArg fn, void* arg, int mode);
void detachInterrupt(uint8_t pin);

// ── ESP32 的 LEDC（PWM）。同時支援 3.x（用腳位）與 2.x（用通道）的寫法
bool ledcAttach(uint8_t pin, uint32_t freq, uint8_t resolution);
bool ledcAttachChannel(uint8_t pin, uint32_t freq, uint8_t resolution, uint8_t channel);
bool ledcWrite(uint8_t pinOrChannel, uint32_t duty);
uint32_t ledcRead(uint8_t pinOrChannel);
uint32_t ledcReadFreq(uint8_t pinOrChannel);
uint32_t ledcWriteTone(uint8_t pinOrChannel, uint32_t freq);
uint32_t ledcChangeFrequency(uint8_t pin, uint32_t freq, uint8_t resolution);
bool ledcDetach(uint8_t pin);
uint32_t ledcSetup(uint8_t channel, uint32_t freq, uint8_t resolution);
void ledcAttachPin(uint8_t pin, uint8_t channel);
void ledcDetachPin(uint8_t pin);

// ── 亂數（固定種子，每次模擬結果一樣）
long random(long howbig);
long random(long howsmall, long howbig);
void randomSeed(unsigned long seed);

// ── 字串與輸出
class String;
class Print {
 public:
  virtual ~Print() {}
  virtual size_t write(uint8_t c) = 0;
  virtual size_t write(const uint8_t* buf, size_t n) { size_t k = 0; while (n--) k += write(*buf++); return k; }
  size_t write(const char* s) { return s ? write((const uint8_t*)s, strlen(s)) : 0; }
  size_t write(const char* s, size_t n) { return write((const uint8_t*)s, n); }
  size_t print(const char* s) { return write(s); }
  size_t print(char c) { return write((uint8_t)c); }
  size_t print(const String& s);
  size_t print(unsigned char v, int base = DEC) { return printU(v, base); }
  size_t print(int v, int base = DEC) { return printS(v, base); }
  size_t print(unsigned int v, int base = DEC) { return printU(v, base); }
  size_t print(long v, int base = DEC) { return printS(v, base); }
  size_t print(unsigned long v, int base = DEC) { return printU(v, base); }
  size_t print(long long v, int base = DEC) { return printS(v, base); }
  size_t print(unsigned long long v, int base = DEC) { return printU(v, base); }
  size_t print(double v, int digits = 2) { return printF(v, digits); }
  size_t print(bool v) { return printU(v ? 1 : 0, DEC); }
  size_t println() { return write((uint8_t)'\r') + write((uint8_t)'\n'); }
  template <class T> size_t println(const T& v) { size_t n = print(v); return n + println(); }
  template <class T> size_t println(const T& v, int f) { size_t n = print(v, f); return n + println(); }
  size_t printf(const char* fmt, ...) __attribute__((format(printf, 2, 3))) {
    char buf[256];
    va_list ap; va_start(ap, fmt);
    int n = vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    if (n < 0) return 0;
    if ((size_t)n >= sizeof buf) n = sizeof buf - 1;
    return write((const uint8_t*)buf, n);
  }
  virtual void flush() {}

 private:
  size_t printU(unsigned long long v, int base) {
    if (base < 2) base = 10;
    char buf[66]; int i = 65; buf[i] = 0;
    do { int d = v % base; buf[--i] = d < 10 ? '0' + d : 'A' + d - 10; v /= base; } while (v);
    return write(buf + i);
  }
  size_t printS(long long v, int base) {
    if (base == 10 && v < 0) return write((uint8_t)'-') + printU(0ULL - (unsigned long long)v, 10);
    // 其他進位照 Arduino：負數印成補數
    return printU(base == 10 ? (unsigned long long)v : (unsigned long)(long)v, base);
  }
  size_t printF(double v, int digits) {
    if (isnan(v)) return write("nan");
    if (isinf(v)) return write("inf");
    if (v > 4294967040.0 || v < -4294967040.0) return write("ovf");
    char buf[48];
    snprintf(buf, sizeof buf, "%.*f", digits < 0 ? 0 : digits > 16 ? 16 : digits, v);
    return write(buf);
  }
};

class Stream : public Print {
 public:
  virtual int available() = 0;
  virtual int read() = 0;
  virtual int peek() = 0;
  void setTimeout(unsigned long ms) { _timeout = ms; }
  unsigned long getTimeout() const { return _timeout; }
  virtual size_t readBytes(uint8_t* buf, size_t n) {
    size_t k = 0;
    unsigned long start = millis();
    while (k < n) {
      int c = read();
      if (c >= 0) { buf[k++] = (uint8_t)c; continue; }
      if (millis() - start >= _timeout) break;
      delay(1);
    }
    return k;
  }
  size_t readBytes(char* buf, size_t n) { return readBytes((uint8_t*)buf, n); }
  String readString();
  String readStringUntil(char end);
  long parseInt(char ignore = 0);
  float parseFloat(char ignore = 0);

 protected:
  unsigned long _timeout = 1000;
  // 照 Arduino Stream.cpp：讀或看下一個字元，最多等 setTimeout() 毫秒，逾時回傳 −1
  int timedRead();
  int timedPeek();
  int peekNextDigit(bool decimal);
};

#include "WString.h"
#include "HardwareSerial.h"
