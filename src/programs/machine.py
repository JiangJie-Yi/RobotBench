# ESP32 MicroPython 的 machine 模組（模擬版）。介面照官方文件，只實作機器人常用的部分。
import _hw

def _id(p):
    return p.id if isinstance(p, Pin) else p

class Pin:
    IN = 1
    OUT = 3
    PULL_UP = 2
    PULL_DOWN = 1
    def __init__(self, id, mode=-1, pull=-1, *, value=None):
        self.id = id
        self._pull = pull
        if mode == Pin.OUT and 34 <= id <= 39:
            raise ValueError("pin can only be input")
        if value is not None:
            self.value(value)
    def value(self, v=None):
        if v is None:
            return _hw.pin_read(self.id, 2 if self._pull == Pin.PULL_UP else 0)
        _hw.pin_write(self.id, 1 if v else 0)
    __call__ = value
    def on(self):
        self.value(1)
    def off(self):
        self.value(0)

class PWM:
    def __init__(self, dest, *, freq=5000, duty_u16=None, duty_ns=None, duty=None):
        self._p = _id(dest)
        if 34 <= self._p <= 39:
            raise ValueError("pin can only be input")
        self._f = freq
        self._d = 0
        if duty_ns is not None:
            self.duty_ns(duty_ns)
        elif duty is not None:
            self.duty(duty)
        else:
            self.duty_u16(duty_u16 or 0)
    def _out(self):
        _hw.pwm_write(self._p, self._d, self._f)
    def freq(self, f=None):
        if f is None:
            return self._f
        self._f = f
        self._out()
    def duty_u16(self, d=None):
        if d is None:
            return int(self._d)
        if not 0 <= d <= 65535:
            raise ValueError("duty_u16 must be from 0 to 65535")
        self._d = int(d)
        self._out()
    def duty(self, d=None):
        if d is None:
            return int(self._d) >> 6
        if not 0 <= d <= 1023:
            raise ValueError("duty must be between 0 and 1023")
        self.duty_u16(d * 65535 // 1023)
    def duty_ns(self, ns=None):
        if ns is None:
            return int(self._d / 65535 * 1000000000 / self._f)
        if not 0 <= ns <= 1000000000 // self._f:
            raise ValueError("duty_ns out of range")
        self._d = ns * self._f / 1000000000 * 65535
        self._out()
    def deinit(self):
        _hw.pwm_off(self._p)

class I2C:
    def __init__(self, id=0, *, scl, sda, freq=400000):
        self._scl = _id(scl)
        self._sda = _id(sda)
        self._f = freq
    def _check(self, addr):
        if not _hw.i2c_probe(self._sda, self._scl, addr):
            raise OSError(19, "ENODEV")
    def scan(self):
        return [a for a in range(8, 120) if _hw.i2c_probe(self._sda, self._scl, a)]
    def readfrom_mem(self, addr, reg, n):
        self._check(addr)
        r = _hw.i2c_read(self._sda, self._scl, reg, n, self._f)
        return bytes([r[i] for i in range(n)])
    def readfrom_mem_into(self, addr, reg, buf):
        self._check(addr)
        r = _hw.i2c_read(self._sda, self._scl, reg, len(buf), self._f)
        for i in range(len(buf)):
            buf[i] = r[i]
    def writeto_mem(self, addr, reg, buf):
        self._check(addr)
        for i in range(len(buf)):
            _hw.i2c_write(self._sda, self._scl, reg + i, buf[i], self._f)

SoftI2C = I2C

class Encoder:
    def __init__(self, id, phase_a, phase_b, *, phases=1, **kw):
        if phases not in (1, 2, 4):
            raise ValueError("phases")
        self._a = _id(phase_a)
        self._b = _id(phase_b)
        self._div = 4 // phases
        self._zero = 0
    def value(self, v=None):
        now = _hw.encoder(self._a, self._b) // self._div
        old = now - self._zero
        if v is not None:
            self._zero = now - v
        return old

class Counter:
    # 數上升緣；引擎轉速脈衝用
    def __init__(self, id, src, **kw):
        self._p = _id(src)
        self._zero = 0
    def value(self, v=None):
        now = _hw.counter(self._p)
        old = now - self._zero
        if v is not None:
            self._zero = now - v
        return old

class UART:
    def __init__(self, id, baudrate=115200, *, tx=None, rx=None, timeout=0, timeout_char=0, **kw):
        self._b = baudrate
        self._tx = _id(tx)
        self._rx = _id(rx)
        self._t = timeout
        if 34 <= self._tx <= 39:
            raise ValueError("pin can only be input")
    def any(self):
        return _hw.uart_any(self._rx)
    def write(self, buf):
        _hw.uart_write(self._tx, self._b, bytes(buf).hex())
        return len(buf)
    def read(self, n=None):
        if n is None:
            n = self.any()
            if not n:
                return None
        s = _hw.uart_read(self._rx, n, self._t * 1000)
        return bytes.fromhex(s) if s else None
    def flush(self):
        pass

def time_pulse_us(pin, level, timeout_us=1000000):
    return _hw.pulse_us(_id(pin), level, timeout_us)
