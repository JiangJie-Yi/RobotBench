// 編碼器計數（ESP32Encoder 函式庫的寫法，用 ESP32 的 PCNT 硬體計數，不用中斷）。
// 和 MicroPython 的 machine.Encoder 一樣：全四倍頻 phases=4、半 phases=2、單邊 phases=1。
#pragma once
#include "Arduino.h"

enum puType { UP, DOWN, NONE };

class ESP32Encoder {
 public:
  static puType useInternalWeakPullResistors;
  void attachFullQuad(int a, int b) { attach(a, b, 1); }
  void attachHalfQuad(int a, int b) { attach(a, b, 2); }
  void attachSingleEdge(int a, int b) { attach(a, b, 4); }
  int64_t getCount() { return now() - _zero; }
  int64_t clearCount() { _zero = now(); return 0; }
  int64_t setCount(int64_t v) { _zero = now() - v; return v; }
  int64_t pauseCount() { return 0; }
  int64_t resumeCount() { return 0; }
  bool isAttached() const { return _a >= 0; }
  void detach() { _a = _b = -1; }

 private:
  int _a = -1, _b = -1, _div = 1;
  int64_t _zero = 0;
  void attach(int a, int b, int div) { _a = a; _b = b; _div = div; _zero = 0; }
  int64_t now() {
    if (_a < 0) return 0;
    int64_t c = __rb_encoder(_a, _b);
    // 向下取整，負數和 Python 的 // 一樣
    return c >= 0 ? c / _div : -((-c + _div - 1) / _div);
  }
};
