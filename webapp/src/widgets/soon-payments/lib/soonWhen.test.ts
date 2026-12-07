import { describe, expect, it } from 'vitest';
import { soonWhen } from './soonWhen';

describe('«Скоро»: when a payment is expected (#789)', () => {
  it('says today, tomorrow and in N days with the right word', () => {
    expect([0, 1, 2, 4, 5, 7, 11, 21, 22].map(soonWhen)).toEqual([
      'Сегодня', 'Завтра', 'Через 2 дня', 'Через 4 дня', 'Через 5 дней', 'Через 7 дней', 'Через 11 дней', 'Через 21 день', 'Через 22 дня',
    ]);
  });
});
