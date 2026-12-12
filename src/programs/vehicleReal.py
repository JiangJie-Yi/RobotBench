# 汽油引擎車（真實電氣架構）：ESP32 當車輛控制器，兼做最基本的引擎控制
# 接線見 notes/handoff/automotive.md 的接線表。ESP32 只出 3.3 V 邏輯，
# 經 SN74ACT125（5 V 緩衝）→ VNLD5090（低邊開關）才去推噴油嘴與繼電器；點火線圈內建功率晶體。
#
# 限制（也寫在交接筆記）：
# - 噴油與點火要對齊曲軸角度，精度要幾十微秒。MicroPython 的中斷有延遲、會被記憶體回收打斷，
#   所以這裡用「每一齒判斷一次」的做法（60-2 齒盤，一齒 6°），只當參考邏輯；量產要用 C 寫在硬體計時器上，
#   或交給專用引擎電腦，ESP32 只管車輛層。
# - 沒有進氣壓力、水溫、含氧感測器（ESP32 的 ADC1 腳已經用完），所以油量用「節氣門開度 × 轉速」查表（Alpha-N），開迴路。
from machine import Pin, PWM, ADC
import time

# ── 腳位（和 vehicleReal.ts 的 PINS 相同）
INJ_A, INJ_B = Pin(25, Pin.OUT, value=0), Pin(26, Pin.OUT, value=0)   # 1、4 缸／2、3 缸噴油（高電位＝噴）
IGN_A, IGN_B = Pin(27, Pin.OUT, value=0), Pin(14, Pin.OUT, value=0)   # 1、4 缸／2、3 缸點火（高電位充磁，放開跳火）
MAIN, PUMP, START = Pin(4, Pin.OUT, value=0), Pin(16, Pin.OUT, value=0), Pin(17, Pin.OUT, value=0)
ETB = PWM(Pin(18), freq=1000, duty_u16=0)                             # 節氣門 H 橋（VNH5019）
ETB_A, ETB_B = Pin(19, Pin.OUT, value=0), Pin(21, Pin.OUT, value=0)
BRK, CLT, SEL, GATE = [PWM(Pin(n), freq=50, duty_ns=1000000) for n in (22, 23, 13, 5)]  # 線性伺服，1–2 ms
STEER = PWM(Pin(32), freq=100, duty_ns=1500000)
CKP = Pin(34, Pin.IN)                                                 # 霍爾開集極，調理板上拉到 3.3 V
TPS1, TPS2, VBAT = ADC(Pin(36)), ADC(Pin(39)), ADC(Pin(33))
for a in (TPS1, TPS2, VBAT):
    a.atten(ADC.ATTN_11DB)
TPS_K = (33 + 10) / 10           # 調理板分壓 33 k／10 k
BAT_K = (100 + 15) / 15          # 調理板分壓 100 k／15 k

def volts(adc, k):
    return adc.read_uv() / 1e6 * k

def pos(pwm, x):                 # 線性伺服：0 收回、1 伸出到底
    pwm.duty_ns(int(1000000 + max(0, min(1, x)) * 1000000))

# ── 電子節氣門：兩路感測器互相比對，不一致就斷電讓彈簧回到預設開度
etb_fault, etb_i = False, 0.0
def throttle():
    t1 = volts(TPS1, TPS_K) / 5          # 輸出 I：0→5 V 對 0→90°
    t2 = 1 - volts(TPS2, TPS_K) / 5      # 輸出 II：5→0 V
    return t1, t2

def etb_drive(want):
    global etb_fault, etb_i
    t1, t2 = throttle()
    if abs(t1 - t2) > 0.05:
        etb_fault = True
    if etb_fault:
        ETB.duty_u16(0); ETB_A.off(); ETB_B.off()
        return t1
    err = want - t1
    etb_i = max(-0.3, min(0.3, etb_i + err * 0.02))
    u = max(-1, min(1, 4 * err + etb_i))
    ETB_A.value(u > 0); ETB_B.value(u < 0)
    ETB.duty_u16(int(abs(u) * 65535))
    return t1

# ── 曲軸：60-2 齒盤，缺齒的間隔約是平常的 3 倍
TDC_TOOTH = 9                    # 第 1 缸上死點在缺齒後第幾齒，要上車量（假設值）
tooth, last, prev, rev_us, synced = 0, 0, 0, 0, False
advance, dwell_us, pulse_us, run = 10, 3500, 0, False
inj_off_a = inj_off_b = -1

def spark_teeth(tdc):
    us_per_deg = rev_us / 360 if rev_us else 1e9
    fire = (tdc - advance // 6) % 58
    charge = (fire - int(dwell_us / us_per_deg / 6) - 1) % 58
    return charge, fire

def on_tooth(p):
    global tooth, last, prev, rev_us, synced, inj_off_a, inj_off_b
    t = time.ticks_us()
    dt = time.ticks_diff(t, last)
    last = t
    if prev and dt > 2 * prev:
        if synced:
            rev_us = dt + 57 * prev        # 粗估一轉時間
        tooth, synced = 0, True
    else:
        tooth += 1
    prev = dt
    if not (synced and run):
        return
    ca, fa = spark_teeth(TDC_TOOTH)        # 1、4 缸
    cb, fb = spark_teeth(TDC_TOOTH + 30)   # 2、3 缸（差 180°）
    if tooth == ca: IGN_A.on()
    if tooth == fa: IGN_A.off()
    if tooth == cb: IGN_B.on()
    if tooth == fb: IGN_B.off()
    # 半順序噴射：每轉每對噴一次，結束點換算成齒數
    n = max(1, int(pulse_us / (rev_us / 58))) if rev_us else 1
    if tooth == 20: INJ_A.on(); inj_off_a = (20 + n) % 58
    if tooth == 50: INJ_B.on(); inj_off_b = (50 + n) % 58
    if tooth == inj_off_a: INJ_A.off()
    if tooth == inj_off_b: INJ_B.off()

CKP.irq(trigger=Pin.IRQ_FALLING, handler=on_tooth)

def rpm():
    return 60000000 / rev_us if synced and rev_us else 0

# ── 油量：Alpha-N 開迴路。每缸 2487/4 cm³、空氣 1.18 kg/m³、空燃比 14.7、噴油嘴 237 g/min
AIR_G = 2.487e-3 / 4 * 1.18 * 1000
FLOW = 237 / 60 / 1e6            # g/µs
DEAD = 900                        # 開閥延遲 µs（假設，要實測）
def fuel(t, r):
    ve = 0.35 + 0.6 * min(1, t * 1.6) - 0.1 * max(0, (r - 5000) / 2000)   # 容積效率表（假設）
    return int(AIR_G * ve / 14.7 / FLOW / 2) + DEAD                      # 一轉噴一次，各噴一半

def update():
    global pulse_us, advance
    t1, _ = throttle()
    r = rpm()
    pulse_us = fuel(t1, r)
    advance = int(min(32, 8 + r / 200) - 10 * t1)

def wait(ms, want=None):
    t0 = time.ticks_ms()
    while time.ticks_diff(time.ticks_ms(), t0) < ms:
        update()
        if want is not None:
            etb_drive(want)
        time.sleep_ms(5)

# ── 通電自檢
MAIN.on()                         # 主繼電器：噴油嘴、線圈、節氣門、感測器有電
time.sleep_ms(50)
print("電瓶 %.1f V" % volts(VBAT, BAT_K))
PUMP.on(); time.sleep_ms(2000); PUMP.off()     # 建立油壓
t1, t2 = throttle()
if abs(t1 - t2) > 0.05:
    raise RuntimeError("節氣門兩路感測器不一致")

# ── 起動：踩離合、踩煞車才准起動
pos(CLT, 1); pos(BRK, 0.4); time.sleep_ms(400)
PUMP.on(); run = True
START.on()
t0 = time.ticks_ms()
while rpm() < 500:
    update(); etb_drive(0.04)
    time.sleep_ms(5)
    if time.ticks_diff(time.ticks_ms(), t0) > 3000:
        START.off(); PUMP.off(); MAIN.off()
        raise RuntimeError("引擎發不動")
START.off()
wait(1500, 0.03)
print("怠速 %d rpm" % rpm())

# ── 起步：選一檔（選檔伺服 0.5＝中間，排檔伺服 1＝往前）
pos(SEL, 0.2); wait(300, 0.03); pos(GATE, 1); wait(400, 0.03)
pos(BRK, 0)
for i in range(60):
    pos(CLT, 1 - 0.6 * i / 60)
    wait(20, 0.12)
pos(CLT, 0)
wait(3000, 0.5)
print("起步完成 %d rpm" % rpm())

# ── 收油、煞停、熄火
pos(CLT, 1); wait(300, 0.0)
pos(BRK, 0.6); wait(3000, 0.0)
pos(GATE, 0.5); pos(SEL, 0.5); wait(500, 0.03)
run = False
INJ_A.off(); INJ_B.off(); IGN_A.off(); IGN_B.off()
PUMP.off(); ETB.duty_u16(0)
time.sleep_ms(200)
MAIN.off()
print("停車")
print("PASS")
