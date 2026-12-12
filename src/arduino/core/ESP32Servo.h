// 伺服馬達（ESP32Servo 函式庫的寫法；#include <Servo.h> 也可以）。
// 送 50 Hz 的脈衝：write(角度) 換成 544～2400 µs，和 ESP32Servo 的預設一樣。
#pragma once
#include "Arduino.h"

#define MIN_PULSE_WIDTH 500
#define MAX_PULSE_WIDTH 2500
#define DEFAULT_uS_LOW 544
#define DEFAULT_uS_HIGH 2400

class Servo {
 public:
  int attach(int pin) { return attach(pin, DEFAULT_uS_LOW, DEFAULT_uS_HIGH); }
  int attach(int pin, int minUs, int maxUs) {
    _pin = pin; _min = minUs < MIN_PULSE_WIDTH ? MIN_PULSE_WIDTH : minUs; _max = maxUs > MAX_PULSE_WIDTH ? MAX_PULSE_WIDTH : maxUs;
    pinMode(pin, OUTPUT);
    return 0;
  }
  void setPeriodHertz(int hz) { _hz = hz; }
  void detach() { if (_pin >= 0) __rb_pwm_off(_pin); _pin = -1; }
  bool attached() const { return _pin >= 0; }
  /** 小於 500 當成角度（0～180），否則當成微秒 */
  void write(int value) {
    if (value < MIN_PULSE_WIDTH) { value = constrain(value, 0, 180); value = map(value, 0, 180, _min, _max); }
    writeMicroseconds(value);
  }
  void writeMicroseconds(int us) {
    if (_pin < 0) return;
    us = constrain(us, _min, _max);
    _us = us;
    __rb_pwm_write(_pin, (double)us * _hz / 1e6 * 65535.0, _hz);
  }
  int read() const { return (int)map(_us, _min, _max, 0, 180); }
  int readMicroseconds() const { return _us; }

 private:
  int _pin = -1, _min = DEFAULT_uS_LOW, _max = DEFAULT_uS_HIGH, _us = 1500, _hz = 50;
};
