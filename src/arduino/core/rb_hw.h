// RobotBench 模擬器提供的硬體呼叫。每一個都對應 src/core/sim.ts 的 sim.hw（加上幾個 Arduino 專用的），
// 由 src/arduino/runtime.ts 接上。使用者程式不要直接呼叫，請用 Arduino 的函式。
#pragma once
#include <stdint.h>
#include <stddef.h>

#define RB_IMPORT(n) __attribute__((import_module("rb"), import_name(#n)))
#ifdef __cplusplus
extern "C" {
#endif
RB_IMPORT(pin_mode) void __rb_pin_mode(int pin, int mode);
RB_IMPORT(pin_write) void __rb_pin_write(int pin, int v);
RB_IMPORT(pin_read) int __rb_pin_read(int pin);
RB_IMPORT(pwm_write) void __rb_pwm_write(int pin, double duty16, double freq);
RB_IMPORT(pwm_off) void __rb_pwm_off(int pin);
RB_IMPORT(adc_read) int __rb_adc_read(int pin, int bits);
RB_IMPORT(sleep_us) void __rb_sleep_us(double us);
RB_IMPORT(ticks_us) double __rb_ticks_us(void);
RB_IMPORT(i2c_probe) int __rb_i2c_probe(int sda, int scl, int addr);
RB_IMPORT(i2c_read) void __rb_i2c_read(int sda, int scl, int reg, int n, double freq, uint8_t* out);
RB_IMPORT(i2c_write) void __rb_i2c_write(int sda, int scl, int reg, int byte, double freq);
RB_IMPORT(encoder) int __rb_encoder(int a, int b);
RB_IMPORT(counter) int __rb_counter(int pin);
RB_IMPORT(pulse_us) long __rb_pulse_us(int pin, int level, long timeout);
RB_IMPORT(uart_write) void __rb_uart_write(int tx, long baud, const uint8_t* data, int n);
RB_IMPORT(uart_any) int __rb_uart_any(int rx);
RB_IMPORT(uart_read) int __rb_uart_read(int rx, int n, double timeout_us, uint8_t* out);
RB_IMPORT(attach_irq) void __rb_attach_irq(int pin, int mode, int slot);
RB_IMPORT(detach_irq) void __rb_detach_irq(int pin);
RB_IMPORT(console) void __rb_console(const char* s, int n);
RB_IMPORT(fail) void __rb_fail(const char* s, int n);
RB_IMPORT(loop_end) void __rb_loop_end(void);
#ifdef __cplusplus
}
#endif
