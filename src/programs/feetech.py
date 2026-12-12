# Feetech STS 匯流排伺服驅動。只用到 machine.UART，同一個檔案放進真的 ESP32 也能用
import time, math, struct

class Bus:
    """b = Bus(UART(1, 1000000, tx=Pin(17), rx=Pin(16), timeout=5))，角度一律用 rad，0 在中間"""
    def __init__(self, uart):
        self.u = uart

    def _send(self, id, instr, params):
        b = bytes([id, len(params) + 2, instr]) + bytes(params)
        while self.u.any():                 # 丟掉上次剩下的
            self.u.read()
        self.u.write(b"\xff\xff" + b + bytes([~sum(b) & 255]))

    def _reply(self, n):
        r = self.u.read(n + 6)
        if not r or len(r) < n + 6 or r[0] != 255 or r[1] != 255 or (~sum(r[2:-1]) & 255) != r[-1]:
            return None
        return r

    def ping(self, id):
        self._send(id, 1, b"")
        return self._reply(0) is not None

    def read_mem(self, id, addr, n):
        self._send(id, 2, bytes([addr, n]))
        r = self._reply(n)
        if r is None:
            raise OSError("伺服 %d 沒有回應" % id)
        return r[5:-1]

    def write_mem(self, id, addr, data):
        self._send(id, 3, bytes([addr]) + bytes(data))
        if id != 254:
            self._reply(0)

    def torque(self, id, on):
        self.write_mem(id, 40, [1 if on else 0])

    def limit(self, id, part):              # 最大出力 0 到 1
        self.write_mem(id, 48, struct.pack("<H", int(part * 1000)))

    @staticmethod
    def _goal(angle, speed, acc):
        # 加速度 1、位置 2、時間 2、速度 2 個位元組
        p = max(0, min(4095, int(2048 + angle * 651.8986 + 0.5)))
        return struct.pack("<BHHH", min(254, int(math.degrees(acc) / 8.7)), p, 0, min(32767, int(speed * 651.8986)))

    def move(self, id, angle, speed=0, acc=0):
        """speed rad/s、acc rad/s^2，0 是不限制"""
        self.write_mem(id, 41, self._goal(angle, speed, acc))

    def move_all(self, goals, speed=0, acc=0):
        """goals = {id: 角度}，一個封包同時送給全部伺服"""
        p = bytes([41, 7])
        for id in goals:
            p += bytes([id]) + self._goal(goals[id], speed, acc)
        self._send(254, 0x83, p)

    def state(self, id):
        """回傳 (角度 rad, 角速度 rad/s, 負載 -1..1, 電壓 V, 溫度 C, 電流 A)"""
        d = self.read_mem(id, 56, 15)
        p, v, l = struct.unpack("<HHH", d[0:6])
        i = d[13] | d[14] << 8
        s = lambda x, b: -(x & ((1 << b) - 1)) if x >> b & 1 else x & ((1 << b) - 1)
        return (s(p, 15) - 2048) / 651.8986, s(v, 15) / 651.8986, s(l, 10) / 1000, d[6] / 10, d[7], s(i, 15) * 0.0065

    def temperature(self, id):
        """殼內溫度（°C），超過暫存器 13 的上限（出廠 70）會自動關扭力"""
        return self.read_mem(id, 63, 1)[0]

    def angle(self, id):
        p = struct.unpack("<H", self.read_mem(id, 56, 2))[0]
        return (p - 2048) / 651.8986
