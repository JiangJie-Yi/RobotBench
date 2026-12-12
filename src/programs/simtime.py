# 取代內建 time：時間由模擬器推進，不看電腦時鐘
import _hw

def sleep_us(n):
    _hw.sleep_us(n)
def sleep_ms(n):
    _hw.sleep_us(n * 1000)
def sleep(s):
    _hw.sleep_us(int(s * 1000000))
def ticks_us():
    return _hw.ticks_us() & 0x3fffffff
def ticks_ms():
    return (_hw.ticks_us() // 1000) & 0x3fffffff
def ticks_add(t, d):
    return (t + d) & 0x3fffffff
def ticks_diff(a, b):
    return ((a - b + 0x20000000) & 0x3fffffff) - 0x20000000
def time():
    return _hw.ticks_us() // 1000000
