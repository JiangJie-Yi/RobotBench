/** Feetech STS 匯流排：封包格式與暫存器依 STS3215 通訊協定手冊 */
export interface BusServo {
  id: number;
  regs: Uint8Array;
  /** 讀取前把目前狀態寫進暫存器 */
  refresh(): void;
  /** 寫入暫存器後通知 */
  written(addr: number, n: number): void;
}
export const REG = { ID: 5, P: 21, TORQUE_ON: 40, ACC: 41, GOAL: 42, SPEED: 46, LIMIT: 48, POS: 56, VEL: 58, LOAD: 60, VOLT: 62, TEMP: 63, STATUS: 65, MOVING: 66, CURRENT: 69 } as const;
/** 帶正負號的欄位用最高位（或指定位）當符號，不是二補數 */
export const signed = (v: number, bit = 15) => (v < 0 ? Math.min(-v, (1 << bit) - 1) | (1 << bit) : Math.min(v, (1 << bit) - 1));
export const unsigned = (v: number, bit = 15) => (v & (1 << bit) ? -(v & ((1 << bit) - 1)) : v & ((1 << bit) - 1));
export const put16 = (r: Uint8Array, a: number, v: number) => { r[a] = v & 255; r[a + 1] = (v >> 8) & 255; };
export const get16 = (r: Uint8Array, a: number) => r[a] | (r[a + 1] << 8);
export function freshRegs(id: number) {
  const r = new Uint8Array(128);
  r[0] = 3; r[1] = 9; r[3] = 9; r[4] = 3; r[REG.ID] = id; put16(r, 11, 4095); put16(r, 16, 1000); r[REG.P] = 32; r[22] = 32; r[13] = 70; /* 最高溫度上限，出廠 70 °C */ put16(r, REG.LIMIT, 1000); put16(r, REG.GOAL, 2048);
  return r;
}
const sum = (b: number[]) => ~b.reduce((a, x) => a + x, 0) & 255;
export const packet = (id: number, instr: number, params: number[]) => { const b = [id, params.length + 2, instr, ...params]; return [255, 255, ...b, sum(b)]; };

/** 吃進主機送出的位元組，回傳伺服的回覆。buffer 保留還沒收完的封包 */
export function busTalk(buffer: number[], servos: readonly BusServo[]): number[] {
  const out: number[] = [];
  for (;;) {
    while (buffer.length >= 2 && !(buffer[0] === 255 && buffer[1] === 255 && buffer[2] !== 255)) buffer.shift();
    if (buffer.length < 4 || buffer.length < buffer[3] + 4) return out;
    const n = buffer[3] + 4, p = buffer.splice(0, n), id = p[2], instr = p[4], a = p.slice(5, n - 1);
    if (sum(p.slice(2, n - 1)) !== p[n - 1]) continue;
    const hit = servos.filter((s) => s.id === id || id === 254);
    const write = (s: BusServo, at: number, data: number[]) => { if (at >= 40 || at === REG.P || at === 22 || at === 23) { data.forEach((v, i) => { if (at + i < 56 && at + i < 128) s.regs[at + i] = v; }); s.written(at, data.length); } };
    const reply = (s: BusServo, data: number[]) => out.push(...packet(s.id, 0, data));
    if (instr === 1) hit.forEach((s) => reply(s, []));
    else if (instr === 2 && id !== 254) for (const s of hit) { s.refresh(); reply(s, [...s.regs.slice(a[0], a[0] + a[1])]); }
    else if (instr === 3) for (const s of hit) { write(s, a[0], a.slice(1)); if (id !== 254) reply(s, []); }
    else if (instr === 0x82) for (const q of a.slice(2)) { const s = servos.find((x) => x.id === q); if (s) { s.refresh(); reply(s, [...s.regs.slice(a[0], a[0] + a[1])]); } }
    else if (instr === 0x83) for (let i = 2; i + a[1] < a.length; i += a[1] + 1) { const s = servos.find((x) => x.id === a[i]); if (s) write(s, a[0], a.slice(i + 1, i + 1 + a[1])); }
  }
}
