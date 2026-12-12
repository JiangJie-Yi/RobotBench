// RobotBench Arduino 核心的實作，和使用者的程式一起編譯。
#include "Arduino.h"
#include "Wire.h"
#include "ESP32Encoder.h"

namespace __rb {
int analogBits = RB_PWM_BITS, analogReadBitsN = RB_ADC_BITS;
double analogFreq = RB_PWM_FREQ;
}

static void fail(const char* s) { __rb_fail(s, (int)strlen(s)); }

// ── 中斷表：模擬器在下一次硬體呼叫時呼叫 __rb_isr(slot)
struct Isr { int pin; voidFuncPtr fn; voidFuncPtrArg fa; void* arg; };
static Isr isrs[16];
void attachInterruptArg(uint8_t pin, voidFuncPtrArg fn, void* arg, int mode) {
  int slot = -1;
  for (int i = 0; i < 16; i++) if (isrs[i].pin == pin + 1) { slot = i; break; }
  if (slot < 0) for (int i = 0; i < 16; i++) if (!isrs[i].pin) { slot = i; break; }
  if (slot < 0) { fail("attachInterrupt：中斷太多（最多 16 個）"); return; }
  isrs[slot] = {pin + 1, nullptr, fn, arg};
  __rb_attach_irq(pin, mode, slot);
}
void attachInterrupt(uint8_t pin, voidFuncPtr fn, int mode) {
  attachInterruptArg(pin, nullptr, nullptr, mode);
  for (int i = 0; i < 16; i++) if (isrs[i].pin == pin + 1) { isrs[i].fn = fn; isrs[i].fa = nullptr; }
}
void detachInterrupt(uint8_t pin) {
  for (int i = 0; i < 16; i++) if (isrs[i].pin == pin + 1) isrs[i] = {0, nullptr, nullptr, nullptr};
  __rb_detach_irq(pin);
}
extern "C" __attribute__((export_name("__rb_isr"))) void __rb_isr(int slot) {
  if (slot < 0 || slot >= 16) return;
  Isr& s = isrs[slot];
  if (s.fn) s.fn(); else if (s.fa) s.fa(s.arg);
}

// ── LEDC：ESP32 時脈 80 MHz，所以位元數 ≤ log2(80 MHz ÷ 頻率)，和實機一樣超過就失敗
struct Ledc { int pin; uint32_t freq; uint8_t bits; uint32_t duty; };
static Ledc pins[64];       // 3.x：用腳位
static Ledc channels[16];   // 2.x：用通道
static bool oldApi = false;
static bool resolutionOk(uint32_t freq, uint8_t bits) {
  if (!freq || bits < 1 || bits > 20) return false;
  return ((double)(1UL << bits)) * freq <= 80e6;
}
static Ledc* ledcFor(uint8_t x) {
  if (oldApi) return x < 16 ? &channels[x] : nullptr;
  return x < 64 && pins[x].bits ? &pins[x] : nullptr;
}
// esp32-hal-ledc.c：max_duty = 1 << 位元，責任比 = duty ÷ 2^位元；duty 超過 max_duty 才夾住，所以 duty = 2^位元 才是全開
static void ledcOut(Ledc& l) {
  if (l.pin < 0 || !l.bits) return;
  const double top = (double)(1UL << l.bits);
  double d = l.duty > top ? top : l.duty;
  __rb_pwm_write(l.pin, d * 65535.0 / top, l.freq);
}
/** 把通道或腳目前的設定重新送到腳上（改頻率、ledcWriteTone 後實機會立刻改計時器） */
static void ledcRefresh(uint8_t x, Ledc& l) {
  if (oldApi) { for (int p = 0; p < 64; p++) if (pins[p].pin == x + 1000) { Ledc o = l; o.pin = p; ledcOut(o); } }
  else ledcOut(l);
}
bool ledcAttach(uint8_t pin, uint32_t freq, uint8_t bits) {
  if (pin >= 64) return false;
  if (!resolutionOk(freq, bits)) { fail("ledcAttach：這個頻率做不到這麼多位元（ESP32：位元數 ≤ log2(80 MHz ÷ 頻率)）"); return false; }
  __rb_pin_mode(pin, OUTPUT);
  pins[pin] = {pin, freq, bits, 0};
  return true;
}
bool ledcAttachChannel(uint8_t pin, uint32_t freq, uint8_t bits, uint8_t) { return ledcAttach(pin, freq, bits); }
bool ledcWrite(uint8_t x, uint32_t duty) {
  Ledc* l = ledcFor(x);
  if (!l) { fail(oldApi ? "ledcWrite：這個通道沒有設定（先 ledcSetup）" : "ledcWrite：這支腳沒有設定（先 ledcAttach）"); return false; }
  l->duty = duty;
  ledcRefresh(x, *l);
  return true;
}
uint32_t ledcRead(uint8_t x) { Ledc* l = ledcFor(x); return l ? l->duty : 0; }
uint32_t ledcReadFreq(uint8_t x) { Ledc* l = ledcFor(x); return l ? l->freq : 0; }
uint32_t ledcWriteTone(uint8_t x, uint32_t freq) {
  Ledc* l = ledcFor(x);
  if (!l) return 0;
  if (!freq) { l->duty = 0; } else { l->freq = freq; l->bits = 10; l->duty = 512; }
  ledcRefresh(x, *l);
  return freq;
}
uint32_t ledcChangeFrequency(uint8_t pin, uint32_t freq, uint8_t bits) {
  Ledc* l = ledcFor(pin);
  if (!l || !resolutionOk(freq, bits)) return 0;
  l->freq = freq; l->bits = bits;
  ledcRefresh(pin, *l);
  return freq;
}
bool ledcDetach(uint8_t pin) { if (pin < 64) { pins[pin] = {0, 0, 0, 0}; __rb_pwm_off(pin); } return true; }
uint32_t ledcSetup(uint8_t ch, uint32_t freq, uint8_t bits) {
  oldApi = true;
  if (ch >= 16 || !resolutionOk(freq, bits)) return 0;
  channels[ch] = {-1, freq, bits, 0};
  return freq;
}
void ledcAttachPin(uint8_t pin, uint8_t ch) { oldApi = true; if (pin < 64 && ch < 16) { __rb_pin_mode(pin, OUTPUT); pins[pin].pin = ch + 1000; } }
void ledcDetachPin(uint8_t pin) { if (pin < 64) { pins[pin].pin = 0; __rb_pwm_off(pin); } }

// ── 亂數
static uint32_t seed = 1;
void randomSeed(unsigned long s) { if (s) seed = s; }
long random(long howbig) {
  if (howbig <= 0) return 0;
  seed = seed * 1103515245u + 12345u;
  return (long)((seed >> 1) % (unsigned long)howbig);
}
long random(long lo, long hi) { return lo >= hi ? lo : lo + random(hi - lo); }

// ── 序列埠
HardwareSerial Serial(0);
HardwareSerial Serial1(1);
HardwareSerial Serial2(2);
TwoWire Wire;
TwoWire Wire1;
puType ESP32Encoder::useInternalWeakPullResistors = UP;

void HardwareSerial::begin(unsigned long baud, uint32_t, int8_t rx, int8_t tx, bool, unsigned long, uint8_t) {
  _baud = baud;
  _rx = rx >= 0 ? rx : _num == 1 ? RB_RX1 : _num == 2 ? RB_RX2 : -1;
  _tx = tx >= 0 ? tx : _num == 1 ? RB_TX1 : _num == 2 ? RB_TX2 : -1;
}
size_t HardwareSerial::write(uint8_t c) {
  if (_num == 0) { __rb_console((const char*)&c, 1); return 1; }
  if (_outLen >= (int)sizeof _out) sendPending();
  _out[_outLen++] = c;
  return 1;
}
size_t HardwareSerial::write(const uint8_t* buf, size_t n) {
  if (_num == 0) { __rb_console((const char*)buf, (int)n); return n; }
  for (size_t i = 0; i < n; i++) { if (_outLen >= (int)sizeof _out) sendPending(); _out[_outLen++] = buf[i]; }
  sendPending();
  return n;
}
void HardwareSerial::sendPending() {
  if (!_outLen) return;
  if (!_baud) { _outLen = 0; fail("Serial1／Serial2 還沒有 begin()"); return; }
  __rb_uart_write(_tx, (long)_baud, _out, _outLen);
  _outLen = 0;
}
void HardwareSerial::flush() { sendPending(); }
bool HardwareSerial::fill() {
  if (_num == 0 || !_baud) return false;
  int n = __rb_uart_any(_rx);
  if (n <= 0) return false;
  if (n > (int)sizeof _in) n = sizeof _in;
  _inHead = 0;
  _inLen = __rb_uart_read(_rx, n, 0, _in);
  return _inLen > 0;
}
int HardwareSerial::available() {
  sendPending();
  if (_num == 0 || !_baud) return 0;
  return _inLen - _inHead + __rb_uart_any(_rx);
}
int HardwareSerial::read() {
  sendPending();
  if (_inHead >= _inLen && !fill()) return -1;
  return _in[_inHead++];
}
int HardwareSerial::peek() {
  sendPending();
  if (_inHead >= _inLen && !fill()) return -1;
  return _in[_inHead];
}
/** 先拿已收到的，剩下的最多等 setTimeout() 毫秒；和 MicroPython 的 UART.read(n) 一樣是一次呼叫 */
size_t HardwareSerial::readBytes(uint8_t* buf, size_t n) {
  sendPending();
  size_t k = 0;
  while (k < n && _inHead < _inLen) buf[k++] = _in[_inHead++];
  if (k == n || _num == 0 || !_baud) return k;
  return k + __rb_uart_read(_rx, (int)(n - k), _timeout * 1000.0, buf + k);
}
void __rb_tx_flush_all() { Serial1.sendPending(); Serial2.sendPending(); }

// ── Stream 的文字讀取，照 Arduino 核心 Stream.cpp：等資料最多 setTimeout() 毫秒；數字讀到非數字就停，後面的留在緩衝區
int Stream::timedRead() {
  unsigned long start = millis();
  for (;;) { int c = read(); if (c >= 0) return c; if (millis() - start >= _timeout) return -1; delay(1); }
}
int Stream::timedPeek() {
  unsigned long start = millis();
  for (;;) { int c = peek(); if (c >= 0) return c; if (millis() - start >= _timeout) return -1; delay(1); }
}
/** 跳過不是數字的字元（會讀掉），回傳下一個數字、'-'（或 '.'），逾時回傳 −1 */
int Stream::peekNextDigit(bool decimal) {
  for (;;) {
    int c = timedPeek();
    if (c < 0 || c == '-' || (c >= '0' && c <= '9') || (decimal && c == '.')) return c;
    read();
  }
}
String Stream::readString() { String s; int c; while ((c = timedRead()) >= 0) s += (char)c; return s; }
String Stream::readStringUntil(char end) { String s; int c; while ((c = timedRead()) >= 0 && c != end) s += (char)c; return s; }
long Stream::parseInt(char ignore) {
  bool neg = false; long v = 0;
  int c = peekNextDigit(false);
  if (c < 0) return 0;
  do {
    if (c == ignore) {}
    else if (c == '-') neg = true;
    else if (c >= '0' && c <= '9') v = v * 10 + c - '0';
    read();
    c = timedPeek();
  } while ((c >= '0' && c <= '9') || (ignore && c == ignore));
  return neg ? -v : v;
}
float Stream::parseFloat(char ignore) {
  bool neg = false, frac = false; double v = 0, scale = 1;
  int c = peekNextDigit(true);
  if (c < 0) return 0;
  do {
    if (c == ignore) {}
    else if (c == '-') neg = true;
    else if (c == '.') frac = true;
    else if (c >= '0' && c <= '9') { if (frac) { scale *= 0.1; v += (c - '0') * scale; } else v = v * 10 + c - '0'; }
    read();
    c = timedPeek();
  } while ((c >= '0' && c <= '9') || (c == '.' && !frac) || (ignore && c == ignore));
  return (float)(neg ? -v : v);
}

// ── 進入點
// 執行環境在每個會花時間的硬體呼叫前先呼叫這個，讓 Serial1／Serial2 寫進去的位元組在呼叫當下就送出（實機寫了就開始傳）
extern "C" __attribute__((export_name("__rb_tx_flush"))) void __rb_tx_flush() { __rb_tx_flush_all(); }
extern "C" __attribute__((export_name("__rb_setup"))) void __rb_setup() { setup(); __rb_tx_flush_all(); }
extern "C" __attribute__((export_name("__rb_loop"))) void __rb_loop() { loop(); __rb_tx_flush_all(); __rb_loop_end(); }
