import { useEffect, useRef, useState, type ReactNode } from 'react';

/** 只認數字、+ - * / 與括號的小算式；不用 eval */
export function calc(src: string): number | null {
  const s = src.replace(/\s+/g, '').replace(/[−–]/g, '-').replace(/×/g, '*').replace(/÷/g, '/');
  if (!s || s.length > 80 || !/^[\d.+\-*/()eE]+$/.test(s)) return null;
  let i = 0;
  const num = (): number | null => { const m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(s.slice(i)); if (!m) return null; i += m[0].length; return Number(m[0]); };
  const atom = (d: number): number | null => {
    if (d > 20) return null;
    if (s[i] === '-') { i++; const v = atom(d + 1); return v === null ? null : -v; }
    if (s[i] === '+') { i++; return atom(d + 1); }
    if (s[i] === '(') { i++; const v = sum(d + 1); if (s[i] !== ')') return null; i++; return v; }
    return num();
  };
  const prod = (d: number): number | null => { let v = atom(d); while (v !== null && (s[i] === '*' || s[i] === '/')) { const o = s[i++], w = atom(d); if (w === null) return null; v = o === '*' ? v * w : v / w; } return v; };
  const sum = (d: number): number | null => { let v = prod(d); while (v !== null && (s[i] === '+' || s[i] === '-')) { const o = s[i++], w = prod(d); if (w === null) return null; v = o === '+' ? v + w : v - w; } return v; };
  const v = sum(0);
  return v !== null && i === s.length && Number.isFinite(v) ? v : null;
}
/** 數字欄的輸入：「+10」加 10、「--10」減 10、「*2」「/2」乘除目前的值；其他照算式算成新的值 */
export function numInput(src: string, now: number): number | null {
  const s = src.trim().replace(/^−−/, '--');
  if (s.startsWith('--')) { const v = calc(s.slice(2)); return v === null ? null : now - v; }
  if (/^[+*/]/.test(s)) { const v = calc(s.slice(1)); if (v === null) return null; return s[0] === '+' ? now + v : s[0] === '*' ? now * v : now / v; }
  return calc(s);
}

/** 數字欄：打完按 Enter 或離開才生效；上下鍵微調，Shift 十倍 */
export function Num({ label, value, unit = '', step = 1, min = -Infinity, max = Infinity, onChange, disabled }: { label: string; value: number; unit?: string; step?: number; min?: number; max?: number; onChange: (v: number) => void; disabled?: boolean }) {
  const text = String(+value.toPrecision(7)), [draft, setDraft] = useState<string | null>(null);
  useEffect(() => setDraft(null), [value]);
  const commit = (s: string) => { const v = numInput(s, value); setDraft(null); if (v !== null && Number.isFinite(v) && v !== value) onChange(Math.min(max, Math.max(min, +v.toPrecision(9)))); };
  // 在欄名上按住左右拖可以調數值（每像素一個 step，Shift 十倍、Alt 十分之一）
  const scrub = useRef<{ x: number; v: number } | null>(null);
  return (
    <label className="num"><span className={disabled ? undefined : 'scrub'} title={disabled ? undefined : '按住左右拖可以調；欄位裡可以打 +10、--10、*2 或算式'}
      onPointerDown={(e) => { if (disabled || e.button !== 0) return; e.preventDefault(); try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 合成的指標不能抓 */ } scrub.current = { x: e.clientX, v: value }; }}
      onPointerMove={(e) => { const s = scrub.current; if (!s) return; const k = step * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1), n = Math.round((e.clientX - s.x) / 2); setDraft(String(+Math.min(max, Math.max(min, s.v + n * k)).toPrecision(9))); }}
      onPointerUp={(e) => { const s = scrub.current; scrub.current = null; if (!s) return; const k = step * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1), n = Math.round((e.clientX - s.x) / 2); setDraft(null); if (n) onChange(Math.min(max, Math.max(min, +(s.v + n * k).toPrecision(9)))); }}>{label}</span>
      <input inputMode="decimal" disabled={disabled} value={draft ?? text} aria-label={`${label}${unit && `（${unit}）`}`} onChange={(e) => setDraft(e.target.value)} onFocus={(e) => e.target.select()} onBlur={(e) => draft !== null && commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit(e.currentTarget.value);
          if (e.key === 'Escape') setDraft(null);
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); const k = step * (e.shiftKey ? 10 : 1) * (e.key === 'ArrowUp' ? 1 : -1); onChange(Math.min(max, Math.max(min, +(value + k).toPrecision(9)))); }
        }} />
      <i>{unit}</i>
    </label>
  );
}
export const Fold = ({ title, open, children }: { title: ReactNode; open?: boolean; children: ReactNode }) => <details className="fold" open={open}><summary>{title}</summary>{children}</details>;
