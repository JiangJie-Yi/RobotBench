// I2C（TwoWire）。接到模擬的 I2C 裝置（目前是 LSM6DSO IMU，位址 0x6B）。
// 「寫暫存器位址＋重新起始＋讀 n 個」和 MicroPython 的 readfrom_mem 一樣，算成一次 i2c 讀取。
#pragma once
#include "Arduino.h"

class TwoWire : public Stream {
 public:
  bool begin(int sda = -1, int scl = -1, uint32_t frequency = 0) {
    _sda = sda >= 0 ? sda : RB_SDA; _scl = scl >= 0 ? scl : RB_SCL;
    if (frequency) _freq = frequency;
    return true;
  }
  bool setPins(int sda, int scl) { _sda = sda; _scl = scl; return true; }
  bool setClock(uint32_t f) { _freq = f; return true; }
  uint32_t getClock() const { return _freq; }
  void end() {}
  void beginTransmission(uint8_t addr) { _addr = addr; _txLen = 0; }
  void beginTransmission(int addr) { beginTransmission((uint8_t)addr); }
  size_t write(uint8_t b) override { if (_txLen >= (int)sizeof _tx) return 0; _tx[_txLen++] = b; return 1; }
  size_t write(const uint8_t* b, size_t n) override { size_t k = 0; while (n--) k += write(*b++); return k; }
  using Print::write;
  /** 0 成功、2 位址沒有回應（NACK） */
  uint8_t endTransmission(bool sendStop = true) {
    _held = -1;
    if (!__rb_i2c_probe(_sda, _scl, _addr)) return 2;
    if (_txLen >= 1) _reg = _tx[0];
    if (_txLen == 1 && !sendStop) _held = _addr;  // 重新起始：接著的 requestFrom 算在同一次讀取裡
    if (_txLen >= 2) for (int i = 1; i < _txLen; i++) __rb_i2c_write(_sda, _scl, _tx[0] + i - 1, _tx[i], _freq);
    else if (_txLen == 1 && sendStop) __rb_sleep_us(2 * 9 * 1e6 / _freq);  // 只寫暫存器位址然後停止
    _txLen = 0;
    return 0;
  }
  uint8_t endTransmission(uint8_t sendStop) { return endTransmission(sendStop != 0); }
  uint8_t requestFrom(uint8_t addr, size_t n, bool sendStop = true) {
    _rxHead = _rxLen = 0;
    if (n > sizeof _rx) n = sizeof _rx;
    const bool held = _held == addr;
    _held = -1;
    if (!held && !__rb_i2c_probe(_sda, _scl, addr)) return 0;
    __rb_i2c_read(_sda, _scl, _reg, (int)n, _freq, _rx);
    _reg += n; _rxLen = n;
    return (uint8_t)n;
  }
  uint8_t requestFrom(int addr, int n) { return requestFrom((uint8_t)addr, (size_t)n, true); }
  uint8_t requestFrom(int addr, int n, int stop) { return requestFrom((uint8_t)addr, (size_t)n, stop != 0); }
  int available() override { return _rxLen - _rxHead; }
  int read() override { return _rxHead < _rxLen ? _rx[_rxHead++] : -1; }
  int peek() override { return _rxHead < _rxLen ? _rx[_rxHead] : -1; }
  void flush() override {}

 private:
  int _sda = RB_SDA, _scl = RB_SCL;
  uint32_t _freq = 100000;  // Arduino 預設 100 kHz
  uint8_t _addr = 0, _reg = 0;
  int _held = -1;
  uint8_t _tx[128];
  int _txLen = 0;
  uint8_t _rx[128];
  int _rxHead = 0, _rxLen = 0;
};

extern TwoWire Wire;
extern TwoWire Wire1;
