// Serial：印到 RobotBench 的輸出區。Serial1、Serial2：板子上的 UART，接到模擬的匯流排（例如 Feetech 伺服）。
#pragma once
#include "Arduino.h"

#define SERIAL_8N1 0x800001c
#define SERIAL_8N2 0x800003c
#define SERIAL_8E1 0x800001e
#define SERIAL_8O1 0x800001f
// 預設腳位照 arduino-esp32 3.x 的 cores/esp32/HardwareSerial.h（CONFIG_IDF_TARGET_ESP32）：RX1 26、TX1 27、RX2 4、TX2 25
#ifndef RB_RX1
#define RB_RX1 26
#endif
#ifndef RB_TX1
#define RB_TX1 27
#endif
#ifndef RB_RX2
#define RB_RX2 4
#endif
#ifndef RB_TX2
#define RB_TX2 25
#endif

void __rb_tx_flush_all();

class HardwareSerial : public Stream {
 public:
  explicit HardwareSerial(int num) : _num(num) {}
  void begin(unsigned long baud, uint32_t config = SERIAL_8N1, int8_t rxPin = -1, int8_t txPin = -1, bool invert = false, unsigned long timeout_ms = 20000UL, uint8_t rxfifo_full_thrhd = 112);
  void end() { flush(); _baud = 0; }
  void setPins(int8_t rx, int8_t tx) { if (rx >= 0) _rx = rx; if (tx >= 0) _tx = tx; }
  unsigned long baudRate() const { return _baud; }
  operator bool() const { return true; }
  size_t write(uint8_t c) override;
  size_t write(const uint8_t* buf, size_t n) override;
  using Print::write;
  int available() override;
  int read() override;
  int peek() override;
  size_t readBytes(uint8_t* buf, size_t n) override;
  using Stream::readBytes;
  void flush() override;
  int availableForWrite() { return 128; }
  void sendPending();

 private:
  int _num;
  int _rx = -1, _tx = -1;
  unsigned long _baud = 0;
  uint8_t _in[256];
  int _inHead = 0, _inLen = 0;
  uint8_t _out[256];
  int _outLen = 0;
  bool fill();
};

extern HardwareSerial Serial;
extern HardwareSerial Serial1;
extern HardwareSerial Serial2;
