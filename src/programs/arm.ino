// 桌上手臂：把右前方的木塊夾到左前方（Arduino C++ 版，和 arm.py 做同一件事）
// 伺服是 Feetech STS 匯流排伺服，接在 Serial2（RX 16、TX 17），1 Mbps
#include <Arduino.h>

// ── Feetech STS 匯流排伺服：只用到 Serial2，同一段放進真的 ESP32 也能用。角度一律用 rad，0 在中間
class Bus {
 public:
  explicit Bus(HardwareSerial& s) : u(s) {}
  bool ping(uint8_t id) { send(id, 1, nullptr, 0); return reply(0); }
  bool readMem(uint8_t id, uint8_t addr, uint8_t n, uint8_t* out) {
    uint8_t p[2] = {addr, n};
    send(id, 2, p, 2);
    if (!reply(n)) { Serial.printf("伺服 %d 沒有回應\n", id); halt(); return false; }
    memcpy(out, r + 5, n);
    return true;
  }
  void writeMem(uint8_t id, uint8_t addr, const uint8_t* data, uint8_t n) {
    uint8_t p[32];
    p[0] = addr; memcpy(p + 1, data, n);
    send(id, 3, p, n + 1);
    if (id != 254) reply(0);
  }
  void torque(uint8_t id, bool on) { uint8_t v = on ? 1 : 0; writeMem(id, 40, &v, 1); }
  void limit(uint8_t id, double part) {            // 最大出力 0 到 1
    uint16_t v = (uint16_t)(part * 1000);
    uint8_t d[2] = {(uint8_t)(v & 255), (uint8_t)(v >> 8)};
    writeMem(id, 48, d, 2);
  }
  /** speed rad/s、acc rad/s^2，0 是不限制 */
  void move(uint8_t id, double angle, double speed = 0, double acc = 0) { uint8_t g[7]; goal(angle, speed, acc, g); writeMem(id, 41, g, 7); }
  /** 一個封包同時送給全部伺服 */
  void moveAll(const uint8_t* ids, const double* angles, int n, double speed = 0, double acc = 0) {
    uint8_t p[2 + 8 * 8];
    p[0] = 41; p[1] = 7;
    int k = 2;
    for (int i = 0; i < n; i++) { p[k++] = ids[i]; goal(angles[i], speed, acc, p + k); k += 7; }
    send(254, 0x83, p, k);
  }
  /** 殼內溫度（°C），超過暫存器 13 的上限（出廠 70）會自動關扭力 */
  int temperature(uint8_t id) { uint8_t d[1]; return readMem(id, 63, 1, d) ? d[0] : -1; }
  double angle(uint8_t id) {
    uint8_t d[2];
    if (!readMem(id, 56, 2, d)) return 0;
    return ((d[0] | d[1] << 8) - 2048) / 651.8986;
  }
  bool failed = false;

 private:
  HardwareSerial& u;
  uint8_t r[64];
  void halt() { failed = true; }
  void send(uint8_t id, uint8_t instr, const uint8_t* params, int n) {
    uint8_t b[96];
    b[0] = 0xFF; b[1] = 0xFF; b[2] = id; b[3] = n + 2; b[4] = instr;
    memcpy(b + 5, params, n);
    uint8_t sum = 0;
    for (int i = 2; i < 5 + n; i++) sum += b[i];
    b[5 + n] = ~sum;
    while (u.available()) u.read();      // 丟掉上次剩下的
    u.write(b, 6 + n);
  }
  bool reply(int n) {
    size_t got = u.readBytes(r, n + 6);
    if ((int)got < n + 6 || r[0] != 255 || r[1] != 255) return false;
    uint8_t sum = 0;
    for (int i = 2; i < n + 5; i++) sum += r[i];
    return (uint8_t)~sum == r[n + 5];
  }
  // 加速度 1、位置 2、時間 2、速度 2 個位元組
  static void goal(double angle, double speed, double acc, uint8_t* g) {
    int p = max(0, min(4095, (int)(2048 + angle * 651.8986 + 0.5)));
    int a = min(254, (int)(degrees(acc) / 8.7));
    int s = min(32767, (int)(speed * 651.8986));
    g[0] = a; g[1] = p & 255; g[2] = p >> 8; g[3] = 0; g[4] = 0; g[5] = s & 255; g[6] = s >> 8;
  }
};

Bus bus(Serial2);
const uint8_t YAW = 1, SHOULDER = 2, ELBOW = 3, WRIST = 4, GRIP = 5;
const uint8_t IDS[4] = {YAW, SHOULDER, ELBOW, WRIST};

// 單位 m：肩高、上臂、前臂、腕到夾持點
const double H = 0.10423, L1 = 0.09713, L2 = 0.08713, TOOL = 0.11913;
const double OPEN = radians(40.0), SHUT = radians(-8.0);
const double REACH = 0.145;          // 木塊在 0.14，固定指要從外側讓開一點

bool hasAt = false;
double at[3];                        // 夾持點現在的 (轉角, 半徑, 高度)
double sag[4] = {0, 0, 0, 0};

/** 夾爪朝正下方，夾持點在半徑 r、高度 z 時的三個關節角 */
bool solve(double r, double z, double& s, double& e, double& w) {
  double x = r, y = z + TOOL - H;
  double d = sqrt(x * x + y * y);
  if (d > L1 + L2 - 0.001) { Serial.println("太遠，搆不到"); return false; }
  double a = atan2(x, y);            // 從正上方往前量
  double b = acos((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d));
  double c = acos((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2));
  s = a - b; e = PI - c; w = PI - s - e;
  return true;
}

void joints(double yaw, double r, double z, double* g) {
  g[0] = yaw;
  solve(r, z, g[1], g[2], g[3]);
}

void send(const double* goal, double speed = 0, double acc = 0) {
  double g[4];
  for (int i = 0; i < 4; i++) g[i] = goal[i] + sag[i];
  bus.moveAll(IDS, g, 4, speed, acc);
}

/** 受力時伺服會停在目標旁邊一點；讀回角度，把差的補進目標 */
void settle(const double* goal) {
  for (int n = 0; n < 8; n++) {
    for (int i = 0; i < 4; i++) sag[i] = constrain(sag[i] + 0.5 * (goal[i] - bus.angle(IDS[i])), -0.3, 0.3);
    send(goal);
    delay(50);
  }
}

/** 夾持點走直線；各關節自己走的話，夾爪會畫弧線撞到木塊 */
void go(double yaw, double r, double z, unsigned long ms) {
  double end[4];
  joints(yaw, r, z, end);
  if (!hasAt) {                      // 第一次從直立位置過去
    send(end, 1.2, 8);
    delay(ms);
  } else {
    unsigned long t0 = millis();
    double u = 0, to[3] = {yaw, r, z}, g[4];
    while (u < 1) {
      u = min(1.0, (double)(millis() - t0) / ms);
      double k = u * u * (3 - 2 * u);
      joints(at[0] + (to[0] - at[0]) * k, at[1] + (to[1] - at[1]) * k, at[2] + (to[2] - at[2]) * k, g);
      send(g);
      delay(10);
    }
  }
  settle(end);
  at[0] = yaw; at[1] = r; at[2] = z; hasAt = true;
}

void grip(double a) {
  bus.move(GRIP, a, 2, 20);
  delay(700);
}

void setup() {
  Serial.begin(115200);
  Serial2.begin(1000000, SERIAL_8N1, 16, 17);
  Serial2.setTimeout(5);
  for (uint8_t i = 1; i <= 5; i++) {
    if (!bus.ping(i)) { Serial.printf("找不到伺服 %d\n", i); return; }
    bus.torque(i, true);
  }

  const double right = radians(-45.0), left = radians(45.0);
  bus.limit(GRIP, 0.5);
  grip(OPEN);
  go(right, REACH, 0.075, 2000);
  go(right, REACH, 0.048, 1500);     // 先停在木塊正上方修正，再慢慢下去
  go(right, REACH, 0.022, 1500);
  grip(SHUT);
  bool held = bus.angle(GRIP) > SHUT + 0.08;   // 夾到東西就關不到底
  Serial.printf("%s 夾爪 %.1f 度\n", held ? "夾住了" : "沒夾到", degrees(bus.angle(GRIP)));
  bus.limit(GRIP, 0.25);             // 夾穩後降低保持力，夾爪才不會一直發熱
  go(right, REACH, 0.075, 1200);
  go(left, REACH, 0.075, 1800);
  bool still = bus.angle(GRIP) > SHUT + 0.08;  // 搬運途中沒有掉
  go(left, REACH, 0.024, 1200);
  grip(OPEN);
  go(left, REACH, 0.075, 1200);
  bus.limit(GRIP, 0.5);
  Serial.printf("夾爪殼內 %d °C\n", bus.temperature(GRIP));
  if (held && still) Serial.println("PASS");
}

void loop() {
  delay(1000);                       // 做完了；Arduino 的程式不會結束，就一直等
}
