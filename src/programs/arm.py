# 桌上手臂：把右前方的木塊夾到左前方
from machine import Pin, UART
from feetech import Bus
import time, math

bus = Bus(UART(1, 1000000, tx=Pin(17), rx=Pin(16), timeout=5))
YAW, SHOULDER, ELBOW, WRIST, GRIP = 1, 2, 3, 4, 5

# 單位 m：肩高、上臂、前臂、腕到夾持點
H, L1, L2, TOOL = 0.10423, 0.09713, 0.08713, 0.11913
OPEN, SHUT = math.radians(40), math.radians(-8)
REACH = 0.145                               # 木塊在 0.14，固定指要從外側讓開一點

for i in range(1, 6):
    if not bus.ping(i):
        raise OSError("找不到伺服 %d" % i)
    bus.torque(i, True)

def solve(r, z):
    """夾爪朝正下方，夾持點在半徑 r、高度 z 時的三個關節角"""
    x, y = r, z + TOOL - H
    d = math.sqrt(x * x + y * y)
    if d > L1 + L2 - 0.001:
        raise ValueError("太遠，搆不到")
    a = math.atan2(x, y)                    # 從正上方往前量
    b = math.acos((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d))
    c = math.acos((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2))
    s, e = a - b, math.pi - c
    return s, e, math.pi - s - e

at = None                                   # 夾持點現在的 (轉角, 半徑, 高度)
sag = {YAW: 0.0, SHOULDER: 0.0, ELBOW: 0.0, WRIST: 0.0}
def joints(yaw, r, z):
    s, e, w = solve(r, z)
    return {YAW: yaw, SHOULDER: s, ELBOW: e, WRIST: w}

def send(goal, speed=0, acc=0):
    bus.move_all({k: goal[k] + sag[k] for k in goal}, speed, acc)

def settle(goal):
    """受力時伺服會停在目標旁邊一點；讀回角度，把差的補進目標"""
    for n in range(8):
        for k in goal:
            sag[k] = max(-0.3, min(0.3, sag[k] + 0.5 * (goal[k] - bus.angle(k))))
        send(goal)
        time.sleep_ms(50)

def go(yaw, r, z, ms):
    """夾持點走直線；各關節自己走的話，夾爪會畫弧線撞到木塊"""
    global at
    end = joints(yaw, r, z)
    if at is None:                          # 第一次從直立位置過去
        send(end, 1.2, 8)
        time.sleep_ms(ms)
    else:
        t0 = time.ticks_ms()
        u = 0
        while u < 1:
            u = min(1.0, time.ticks_diff(time.ticks_ms(), t0) / ms)
            k = u * u * (3 - 2 * u)
            send(joints(*[a + (b - a) * k for a, b in zip(at, (yaw, r, z))]))
            time.sleep_ms(10)
    settle(end)
    at = (yaw, r, z)

def grip(a):
    bus.move(GRIP, a, 2, 20)
    time.sleep_ms(700)

right, left = math.radians(-45), math.radians(45)
bus.limit(GRIP, 0.5)
grip(OPEN)
go(right, REACH, 0.075, 2000)
go(right, REACH, 0.048, 1500)               # 先停在木塊正上方修正，再慢慢下去
go(right, REACH, 0.022, 1500)
grip(SHUT)
held = bus.angle(GRIP) > SHUT + 0.08        # 夾到東西就關不到底
print("夾住了" if held else "沒夾到", "夾爪 %.1f 度" % math.degrees(bus.angle(GRIP)))
bus.limit(GRIP, 0.25)                      # 夾穩後降低保持力，夾爪才不會一直發熱
go(right, REACH, 0.075, 1200)
go(left, REACH, 0.075, 1800)
still = bus.angle(GRIP) > SHUT + 0.08      # 搬運途中沒有掉
go(left, REACH, 0.024, 1200)
grip(OPEN)
go(left, REACH, 0.075, 1200)
bus.limit(GRIP, 0.5)
print("夾爪殼內 %d °C" % bus.temperature(GRIP))
if held and still:
    print("PASS")
