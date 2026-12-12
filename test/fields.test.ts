import { describe, expect, it } from 'vitest';
import { calc, numInput } from '../src/ui/fields.tsx';

describe('數字欄的輸入', () => {
  it('算式', () => {
    expect(calc('12')).toBe(12);
    expect(calc('-3.5')).toBe(-3.5);
    expect(calc('10+2*3')).toBe(16);
    expect(calc('(10+2)*3')).toBe(36);
    expect(calc('1e3/4')).toBe(250);
    expect(calc('5 − 2')).toBe(3);
  });
  it('不認得的字或寫錯就不算', () => {
    for (const s of ['', 'abc', 'alert(1)', '1+', '(1', '1)', '2**3', '1/0', 'x']) expect(calc(s)).toBeNull();
  });
  it('相對輸入', () => {
    expect(numInput('+10', 5)).toBe(15);
    expect(numInput('--10', 5)).toBe(-5);
    expect(numInput('*2', 5)).toBe(10);
    expect(numInput('/2', 5)).toBe(2.5);
    expect(numInput('-10', 5)).toBe(-10);
    expect(numInput('7', 5)).toBe(7);
    expect(numInput('+', 5)).toBeNull();
  });
});
