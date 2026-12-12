// 雙輪平衡車：狀態回授控制（Arduino C++ 版，和 car.py 做同一件事）
// 以 ESP32 Arduino core 3.x 為目標，另外要裝 ESP32Encoder 函式庫；實機請先架高輪子測試
#include <Wire.h>
#include <ESP32Encoder.h>

// 控制增益：角度、角速度、位移、速度
const double K_ANGLE = 2.73;
const double K_RATE  = 0.297;
const double K_POS   = 0.806;
const double K_VEL   = 1.535;
const double K_YAW   = 0.4;

const double WHEEL_R = 0.04;        // 輪半徑 m
const double COUNTS  = 979.62;      // 輪子每轉一圈的編碼器計數
const unsigned long PERIOD = 5000;  // 控制週期 us（200 Hz）
const uint8_t IMU = 0x6B;
const int PWM_BITS = 11;            // ESP32 在 20 kHz 最多 11 位元（80 MHz ÷ 20 kHz = 4000）
const double M_PER_COUNT = 2 * PI * WHEEL_R / COUNTS;

struct Motor {
  int a, b, pwm;
  void begin() {
    pinMode(a, OUTPUT); digitalWrite(a, LOW);
    pinMode(b, OUTPUT); digitalWrite(b, LOW);
    ledcAttach(pwm, 20000, PWM_BITS);
    ledcWrite(pwm, 0);
  }
  void drive(double u) {            // u: -1 到 1
    u = constrain(u, -1.0, 1.0);
    digitalWrite(a, u > 0);
    digitalWrite(b, u < 0);
    ledcWrite(pwm, (uint32_t)(fabs(u) * (1 << PWM_BITS)));   // ESP32 的全開是 duty = 2^位元
  }
};

Motor left = {25, 26, 27}, right = {18, 19, 23};
ESP32Encoder encL, encR;

uint8_t readReg(uint8_t reg) {
  Wire.beginTransmission(IMU);
  Wire.write(reg);
  Wire.endTransmission(false);
  Wire.requestFrom(IMU, (size_t)1);
  return Wire.read();
}

void writeReg(uint8_t reg, uint8_t value) {
  Wire.beginTransmission(IMU);
  Wire.write(reg);
  Wire.write(value);
  Wire.endTransmission();
}

// 回傳角速度（rad/s）與加速度計算出的角度（rad）
void readImu(double& gyro, double& accAngle) {
  Wire.beginTransmission(IMU);
  Wire.write(0x22);
  Wire.endTransmission(false);
  Wire.requestFrom(IMU, (size_t)12);
  int16_t v[6];
  for (int i = 0; i < 6; i++) { uint8_t lo = Wire.read(), hi = Wire.read(); v[i] = (int16_t)(lo | hi << 8); }
  // v: gx, gy, gz, ax, ay, az
  gyro = radians(v[1] * 0.0175);
  accAngle = atan2(-(double)v[3], (double)v[5]);
}

double rate, angle, bias = 0, lastPos = 0, vel = 0;
unsigned long last;
bool fallen = false;

void setup() {
  Serial.begin(115200);
  Wire.begin(21, 22, 400000);
  if (readReg(0x0F) != 0x6C) {
    Serial.println("找不到 LSM6DSO");
    fallen = true;
    return;
  }
  writeReg(0x10, 0x60);   // 加速度計 416 Hz, ±2 g
  writeReg(0x11, 0x64);   // 陀螺儀 416 Hz, ±500 dps

  left.begin();
  right.begin();
  pinMode(34, INPUT); pinMode(35, INPUT); pinMode(36, INPUT); pinMode(39, INPUT);
  encL.attachFullQuad(34, 35);
  encR.attachFullQuad(36, 39);

  delay(10);              // 等第一筆感測資料
  readImu(rate, angle);
  last = micros();
  Serial.printf("開始平衡，初始角度 %.1f 度\n", degrees(angle));
}

void loop() {
  if (fallen) { delay(100); return; }
  while (micros() - last < PERIOD) delayMicroseconds(50);
  unsigned long now = micros();
  double dt = (now - last) / 1000000.0;
  last = now;

  // 互補濾波：短時間信陀螺儀，長時間信加速度計，並估計陀螺儀偏移
  double gyro, accAngle;
  readImu(gyro, accAngle);
  rate = gyro - bias;
  angle += rate * dt;
  double err = accAngle - angle;
  angle += 0.5 * err * dt;
  bias -= 0.05 * err * dt;

  if (fabs(angle) > 0.7) {             // 倒了就斷電，保護馬達
    left.drive(0);
    right.drive(0);
    Serial.println("傾倒，停止馬達");
    fallen = true;
    return;
  }

  // 編碼器量的是輪子相對車身的角度，加回車身角度才是實際位移
  long cl = encL.getCount(), cr = encR.getCount();
  double pos = (cl + cr) / 2.0 * M_PER_COUNT + angle * WHEEL_R;
  vel += 0.3 * ((pos - lastPos) / dt - vel);
  lastPos = pos;

  double u = K_ANGLE * angle + K_RATE * rate + K_POS * pos + K_VEL * vel;
  double turn = K_YAW * (cr - cl) * M_PER_COUNT;
  left.drive(u + turn);
  right.drive(u - turn);
}
