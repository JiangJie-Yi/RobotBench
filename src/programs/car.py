# 雙輪平衡車：狀態回授控制
# 同樣的寫法以 ESP32 MicroPython 為目標；實機請先架高輪子測試
from machine import Pin, PWM, I2C, Encoder
import time, math, struct

# 控制增益：角度、角速度、位移、速度
K_ANGLE = 2.73
K_RATE  = 0.297
K_POS   = 0.806
K_VEL   = 1.535
K_YAW   = 0.4

WHEEL_R = 0.04          # 輪半徑 m
COUNTS  = 979.62        # 輪子每轉一圈的編碼器計數
PERIOD  = 5000          # 控制週期 us（200 Hz）
IMU     = 0x6B

i2c = I2C(0, scl=Pin(22), sda=Pin(21), freq=400000)
if i2c.readfrom_mem(IMU, 0x0F, 1)[0] != 0x6C:
    raise OSError("找不到 LSM6DSO")
i2c.writeto_mem(IMU, 0x10, bytes([0x60]))   # 加速度計 416 Hz, ±2 g
i2c.writeto_mem(IMU, 0x11, bytes([0x64]))   # 陀螺儀 416 Hz, ±500 dps


class Motor:
    def __init__(self, ina, inb, pwm):
        self.a = Pin(ina, Pin.OUT, value=0)
        self.b = Pin(inb, Pin.OUT, value=0)
        self.pwm = PWM(Pin(pwm), freq=20000, duty_u16=0)

    def drive(self, u):                     # u: -1 到 1
        u = max(-1.0, min(1.0, u))
        self.a.value(u > 0)
        self.b.value(u < 0)
        self.pwm.duty_u16(int(abs(u) * 65535))


left, right = Motor(25, 26, 27), Motor(18, 19, 23)
enc_l = Encoder(0, Pin(34, Pin.IN), Pin(35, Pin.IN), phases=4)
enc_r = Encoder(1, Pin(36, Pin.IN), Pin(39, Pin.IN), phases=4)
M_PER_COUNT = 2 * math.pi * WHEEL_R / COUNTS


def read_imu():
    gx, gy, gz, ax, ay, az = struct.unpack("<hhhhhh", i2c.readfrom_mem(IMU, 0x22, 12))
    return math.radians(gy * 0.0175), math.atan2(-ax, az)


time.sleep_ms(10)                           # 等第一筆感測資料
rate, angle = read_imu()
bias = 0.0
last_pos = 0.0
vel = 0.0
last = time.ticks_us()
print("開始平衡，初始角度 %.1f 度" % math.degrees(angle))

while True:
    while time.ticks_diff(time.ticks_us(), last) < PERIOD:
        time.sleep_us(50)
    now = time.ticks_us()
    dt = time.ticks_diff(now, last) / 1000000
    last = now

    # 互補濾波：短時間信陀螺儀，長時間信加速度計，並估計陀螺儀偏移
    gyro, acc_angle = read_imu()
    rate = gyro - bias
    angle += rate * dt
    err = acc_angle - angle
    angle += 0.5 * err * dt
    bias -= 0.05 * err * dt

    if abs(angle) > 0.7:                    # 倒了就斷電，保護馬達
        left.drive(0)
        right.drive(0)
        print("傾倒，停止馬達")
        break

    # 編碼器量的是輪子相對車身的角度，加回車身角度才是實際位移
    cl, cr = enc_l.value(), enc_r.value()
    pos = (cl + cr) / 2 * M_PER_COUNT + angle * WHEEL_R
    vel += 0.3 * ((pos - last_pos) / dt - vel)
    last_pos = pos

    u = K_ANGLE * angle + K_RATE * rate + K_POS * pos + K_VEL * vel
    turn = K_YAW * (cr - cl) * M_PER_COUNT
    left.drive(u + turn)
    right.drive(u - turn)
