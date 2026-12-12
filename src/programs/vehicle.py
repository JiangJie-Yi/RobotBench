# 汽油引擎車：發動、起步、換檔加速、轉彎、煞停
from machine import Pin, PWM, Counter
import time

THR, IGN, START = PWM(Pin(25), freq=100, duty_ns=1000000), Pin(26, Pin.OUT, value=0), Pin(27, Pin.OUT, value=0)
CLT, SEL = PWM(Pin(32), freq=100, duty_ns=1000000), PWM(Pin(33), freq=100, duty_ns=1100000)
BRK, STEER = PWM(Pin(18), freq=100, duty_ns=1000000), PWM(Pin(19), freq=100, duty_ns=1500000)
pulses = Counter(0, Pin(34, Pin.IN))

def part(pwm, v):                    # 0 到 1 → 1000 到 2000 us
    pwm.duty_ns(int(1000000 + max(0, min(1, v)) * 1000000))
def gear(n):                         # -1 倒檔、0 空檔、1 到 6
    SEL.duty_ns(1100000 + n * 100000)
def steer(deg):                      # 往左為正；轉向機朝下裝，所以反向
    STEER.duty_ns(int(1500000 - deg * 11111))

last_n, last_t, rpm = 0, time.ticks_us(), 0.0
def engine_speed():                  # 每轉兩個脈衝
    global last_n, last_t, rpm
    n, t = pulses.value(), time.ticks_us()
    dt = time.ticks_diff(t, last_t)
    if dt >= 100000:                 # 太短的話一個脈衝就會跳幾百轉
        rpm = (n - last_n) / 2 * 60000000 / dt
        last_n, last_t = n, t
    return rpm

def wait(ms):
    for _ in range(ms // 10):
        engine_speed()
        time.sleep_ms(10)

# 發動
part(BRK, 0.3)
IGN.on()
START.on()
t0 = time.ticks_ms()
while engine_speed() < 600:
    time.sleep_ms(10)
    if time.ticks_diff(time.ticks_ms(), t0) > 4000:
        raise RuntimeError("引擎發不動")
START.off()
wait(1500)
print("怠速 %d rpm" % rpm)

# 起步：先給油，離合器在一秒多內慢慢接合
gear(1)
wait(600)
part(BRK, 0)
part(THR, 0.5)
wait(250)
for i in range(60):
    part(CLT, 0.08 + 0.22 * i / 60)
    wait(20)
part(CLT, 1)
print("起步完成 %d rpm" % rpm)

# 全油門，6000 rpm 換檔
part(THR, 1)
for g in (2, 3):
    t0 = time.ticks_ms()
    while engine_speed() < 6000:
        time.sleep_ms(10)
        if time.ticks_diff(time.ticks_ms(), t0) > 8000:
            raise RuntimeError("轉速上不去")
    part(THR, 0)
    part(CLT, 0)
    wait(250)
    gear(g)
    wait(450)
    part(THR, 0.4)
    part(CLT, 0.7)
    wait(250)
    part(CLT, 1)
    part(THR, 1)
    print("換到 %d 檔" % g)
wait(800)

# 收油、輕煞、左右轉
part(THR, 0)
part(BRK, 0.35)
wait(1200)
part(BRK, 0)
for a in (4, -4, 0):
    steer(a)
    wait(700)

# 踩離合器煞停
part(CLT, 0)
wait(300)
part(BRK, 0.6)
wait(3500)
gear(0)
wait(500)
print("停車，怠速 %d rpm" % rpm)
IGN.off()
print("PASS")
