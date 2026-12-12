# 小型人形：站好、蹲下、單腳站、慢慢往前走、揮手
from machine import Pin, UART, I2C
from feetech import Bus
import time, math, struct

bus = Bus(UART(1, 1000000, tx=Pin(17), rx=Pin(16), timeout=5))
for i in range(1, 17):
    if not bus.ping(i):
        raise OSError("找不到伺服 %d" % i)
bus.move_all({i: 0.0 for i in range(1, 17)})
for i in range(1, 17):
    bus.torque(i, True)

i2c = I2C(0, scl=Pin(22), sda=Pin(21), freq=400000)
IMU = 0x6B
i2c.writeto_mem(IMU, 0x10, bytes([0x60]))   # 加速度計 416 Hz, 2 g
i2c.writeto_mem(IMU, 0x11, bytes([0x64]))   # 陀螺儀 416 Hz, 500 dps

# 單位 m
HIP, LINK, STAND = 0.05913, 0.08013, 0.2785      # 側擺軸到前後軸、大小腿、側擺軸到踝側擺軸的高度
pitch = roll = 0.0
gx = gy = 0.0
last = time.ticks_us()
def sense():
    global pitch, roll, last, gx, gy
    g = struct.unpack("<hhhhhh", i2c.readfrom_mem(IMU, 0x22, 12))
    now = time.ticks_us()
    dt = time.ticks_diff(now, last) / 1e6
    last = now
    k = math.radians(0.0175)
    gx, gy = g[0] * k, g[1] * k
    ax, ay, az = g[3], g[4], g[5]
    pitch += gy * dt + 0.01 * (math.atan2(-ax, az) - pitch - gy * dt)
    roll += gx * dt + 0.01 * (math.atan2(ay, az) - roll - gx * dt)

def leg(x, y, h):
    """腳相對髖部的位置，回傳 髖側擺、髖前後、膝、踝前後、踝側擺"""
    r = math.atan2(y, h)
    d = math.sqrt(y * y + h * h) - 2 * HIP
    s = math.sqrt(d * d + x * x)
    half = math.acos(min(1.0, s / (2 * LINK)))
    a = math.atan2(x, d)
    return [r, -a - half, 2 * half, a - half, -r]

# 目前的身體姿勢：左右腳各 x, y, 離地；身體前後、左右、高度；手臂 6 個角
now = dict(lx=0, ly=0, lz=0, rx=0, ry=0, rz=0, bx=0, by=0, h=STAND)
arms = [0.0] * 6
KP, KD, KI = 0.35, 0.03, 0.05
STEPS = 6

hold = 0.0
def output():
    global hold
    goal = {}
    # 單腳站時髖關節受力會下垂，骨盆往懸空那側掉；依慣性感測器慢慢扶正，雙腳著地就放掉
    if max(now["lz"], now["rz"]) > 0.001:
        hold = max(-0.15, min(0.15, hold + KI * roll))
    else:
        hold *= 0.95
    for n, s, other in ((1, "l", "r"), (6, "r", "l")):
        q = leg(now[s + "x"] - now["bx"], now[s + "y"] - now["by"], now["h"] - now[s + "z"])
        if now[s + "z"] < 0.002:            # 踩地的腳用踝關節把身體推正
            q[3] += KP * pitch + KD * gy
            q[4] += KP * roll + KD * gx
        if now[other + "z"] > 0.001:
            q[0] += hold
        for k in range(5):
            goal[n + k] = q[k]
    for k in range(6):
        goal[11 + k] = arms[k]
    bus.move_all(goal)

def move(ms, hands=None, **to):
    """ms 毫秒內平順移到新姿勢"""
    global arms
    a, b = dict(now), list(arms)
    t0 = time.ticks_ms()
    while True:
        u = min(1.0, time.ticks_diff(time.ticks_ms(), t0) / ms)
        s = u * u * (3 - 2 * u)
        for k in to:
            now[k] = a[k] + (to[k] - a[k]) * s
        if hands:
            arms = [p + (q - p) * s for p, q in zip(b, hands)]
        sense()
        output()
        if u >= 1:
            return
        time.sleep_ms(8)

def report(what):
    print("%s：前傾 %.1f 度，側傾 %.1f 度" % (what, math.degrees(pitch), math.degrees(roll)))

REST = [0.0, 0.12, -0.3, 0.0, -0.12, -0.3]
move(800, REST, h=0.262)
move(800)
report("站好")
move(1500, h=0.225)
report("蹲下")
move(1500, h=0.262)
move(600)

move(1500, by=0.045)                        # 重心移到左腳上
move(500)
report("重心在左腳")
move(1000, rz=0.03)
move(1500)
report("右腳離地 3 公分")
move(1000, rz=0)
move(1800, by=-0.045)
move(500)
move(1000, lz=0.03)
move(1500)
report("左腳離地 3 公分")
move(1000, lz=0)
move(1500, by=0)

# 慢走：重心先完全移到支撐腳，再跨另一腳。不是動態步行
STEP = 0.04
def step(s, reach):
    side = 1 if s == "r" else -1            # 跨右腳時重心往左
    stand = "l" if s == "r" else "r"
    move(900, by=side * 0.045, bx=now[stand + "x"])
    move(150)
    move(450, **{s + "z": 0.02})
    move(600, **{s + "x": now[stand + "x"] + reach})
    move(450, **{s + "z": 0})
    move(150)

step("r", STEP / 2)
for k in range(STEPS // 2):
    step("l", STEP / 2)
    step("r", STEP / 2)
step("l", 0)
move(1000, by=0, bx=now["lx"])
report("走完，腳步前進 %.0f 公分" % (now["lx"] * 100))

up = [REST[0], REST[1], REST[2], math.radians(170), -0.35, -0.3]
move(1500, up)
for k in range(3):
    move(350, up[:4] + [-0.6, -0.9])
    move(350, up[:4] + [-0.2, -0.3])
move(1500, REST)
report("揮手完成")
if abs(pitch) < 0.2 and abs(roll) < 0.2:
    print("PASS")
while True:
    move(1000)
