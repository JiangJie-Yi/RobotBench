/**
 * 升溫：馬達與伺服用「繞組—外殼—空氣」兩段熱阻，驅動板與電池用一段。
 * 規格書幾乎都沒有熱阻與時間常數，這些是 D 級假設；溫度上限盡量用原廠值。
 */
import { on, type Param } from './param.ts';

const { b, c, d } = on('2026-12-11');
/** 退火銅 20 °C 電阻溫度係數，IEC 60028 */
export const ALPHA_CU = 0.00393;
export const COPPER = c('銅線電阻溫度係數', ALPHA_CU, '1/K', 'IEC 60028 退火銅標準：0.00393/K（20 °C）');
const SIMILAR = '同尺寸有刷馬達常見量級，不是這顆馬達的資料';

/** 有刷馬達或伺服：繞組到外殼、外殼到空氣，各自的時間常數 */
export function windings(o: { rwh: number; rha: number; tauW: number; tauH: number; tmax: number; tmaxSrc?: string; tmaxNote?: string; /** 來源不是這個型號本身時標 C */ tmaxGrade?: 'B' | 'C'; sensor?: boolean }): Record<string, Param> {
  return {
    rwh: d('熱阻：繞組到外殼', o.rwh, 'K/W', { tol: { rel: 0.3 }, critical: true, note: SIMILAR }),
    rha: d('熱阻：外殼到空氣', o.rha, 'K/W', { tol: { rel: 0.3 }, critical: true, note: `${SIMILAR}；靜止空氣、沒有散熱片` }),
    tauW: d('繞組升溫時間常數', o.tauW, 's', { tol: { rel: 0.4 }, note: SIMILAR }),
    tauH: d('外殼升溫時間常數', o.tauH, 's', { tol: { rel: 0.4 }, note: SIMILAR }),
    tmax: o.tmaxSrc ? (o.tmaxGrade === 'C' ? c : b)(o.sensor ? '內部溫度保護' : '溫度上限', o.tmax, '°C', o.tmaxSrc, { note: o.tmaxNote }) : d(o.sensor ? '內部溫度保護' : '繞組溫度上限', o.tmax, '°C', { note: o.tmaxNote ?? '原廠沒有標示；超過就當作會損壞' }),
    alpha: COPPER,
  };
}

/** 驅動板：由原廠連續電流與過熱保護溫度反推熱阻 */
export function bridge(o: { ron: number; continuous: number; shut: number; reset: number; src: string; tau: number }): Record<string, Param> {
  const rth = (o.shut - 25) / (o.continuous ** 2 * o.ron);
  return {
    rth: c('熱阻：晶片到空氣', rth, 'K/W', `連續 ${o.continuous} A 時剛好在 25 °C 環境下到過熱保護溫度：(${o.shut} − 25) ÷ (${o.continuous}² × 導通電阻)`, { tol: { rel: 0.3 }, critical: true, note: '沒有散熱片、平放在靜止空氣中；實際依銅箔與風量差很多' }),
    tau: d('升溫時間常數', o.tau, 's', { tol: { rel: 0.5 } }),
    tshut: b('過熱保護溫度', o.shut, '°C', o.src, { note: '取規格書最小值；典型 175 °C' }), treset: b('過熱保護恢復溫度', o.reset, '°C', o.src),
  };
}

/** 電池：內阻發熱；熱容量用重量 × 比熱 */
export function cell(o: { mass: number; rth: number; tmax: number; src?: string; spec?: number }): Record<string, Param> {
  const heat = o.spec ?? 1000;
  return {
    cth: c('熱容量', o.mass * heat, 'J/K', `重量 × 比熱 ${heat} J/(kg·K)`, { note: '鋰聚合物電芯比熱文獻常見 0.9–1.1 kJ/(kg·K)；比熱本身是假設' }),
    rth: d('熱阻：電池到空氣', o.rth, 'K/W', { tol: { rel: 0.4 }, critical: true, note: '依外殼表面積、自然對流約 10 W/(m²·K) 估計' }),
    tmax: o.src ? b('放電溫度上限', o.tmax, '°C', o.src) : d('放電溫度上限', o.tmax, '°C'),
  };
}

/** 熱的節點：繞組（或單一節點）與外殼 */
export class Heat {
  tw: number; th: number; power = 0; sumP = 0; n = 0; peak: number; tripped = false; noted = false;
  constructor(readonly id: string, readonly kind: 'winding' | 'board' | 'cell', readonly rwh: number, readonly rha: number, readonly cw: number, readonly ch: number, readonly limit: number, readonly ambient: number, readonly sensor = false) {
    this.tw = this.th = this.peak = ambient;
  }
  static of(id: string, kind: Heat['kind'], s: Record<string, number>, ambient: number, sensor = false) {
    if (kind === 'board') return new Heat(id, kind, 0, s.rth, 0, s.tau / s.rth, s.tshut, ambient);
    if (kind === 'cell') return new Heat(id, kind, 0, s.rth, 0, s.cth, s.tmax, ambient);
    return new Heat(id, kind, s.rwh, s.rha, s.tauW / s.rwh, s.tauH / s.rha, s.tmax, ambient, sensor);
  }
  /** 會被保護或判定的溫度：有內部感測器的伺服看外殼附近，其他看最熱的地方 */
  get watched() { return this.sensor ? this.th : this.tw; }
  step(p: number, dt: number) {
    this.power = p; this.sumP += p; this.n++;
    if (this.cw > 0) {
      const q = (this.tw - this.th) / this.rwh;
      this.tw += ((p - q) * dt) / this.cw;
      this.th += ((q - (this.th - this.ambient) / this.rha) * dt) / this.ch;
    } else { this.th += ((p - (this.th - this.ambient) / this.rha) * dt) / this.ch; this.tw = this.th; }
    this.peak = Math.max(this.peak, this.watched);
  }
  /** 一直重複這次的動作：平均功率下的穩態溫度，以及從現在起多久會到上限（秒，到不了是 null） */
  steady() {
    const p = this.n ? this.sumP / this.n : 0, total = p * (this.rwh + this.rha), at = this.ambient + (this.sensor ? p * this.rha : total);
    let tw = this.tw, th = this.th, t = 0;
    const watched = () => (this.sensor ? th : tw), already = watched() >= this.limit;
    if (at > this.limit && !already) {
      const dt = Math.min(0.5, (this.cw > 0 ? this.cw * this.rwh : this.ch * this.rha) / 20);
      while (watched() < this.limit && t < 4 * 3600) {
        if (this.cw > 0) { const q = (tw - th) / this.rwh; tw += ((p - q) * dt) / this.cw; th += ((q - (th - this.ambient) / this.rha) * dt) / this.ch; } else { th += ((p - (th - this.ambient) / this.rha) * dt) / this.ch; tw = th; }
        t += dt;
      }
    }
    return { power: p, temp: at, toLimit: at > this.limit ? (already ? 0 : t < 4 * 3600 ? t : null) : null };
  }
}
