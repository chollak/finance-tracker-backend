import { toDateOnly, todayDateOnly } from '../src/shared/domain/dates/dateOnly';

describe('record dates are the Tashkent calendar day', () => {
  it('keeps a plain date and converts a moment to the day in Tashkent', () => {
    expect(toDateOnly('2026-10-16')).toBe('2026-10-16');
    // 22:30 UTC on the 15th is 03:30 on the 16th in Tashkent (UTC+5)
    expect(toDateOnly('2026-10-15T22:30:00.000Z')).toBe('2026-10-16');
    expect(toDateOnly('2026-10-16T09:00:00.000Z')).toBe('2026-10-16');
    expect(toDateOnly('вчера')).toBe('вчера');
    expect(todayDateOnly(new Date('2026-10-15T20:00:00Z'))).toBe('2026-10-16');
  });
});
