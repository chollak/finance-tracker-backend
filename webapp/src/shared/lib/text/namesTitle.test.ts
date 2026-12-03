import { describe, expect, it } from 'vitest';
import { capitalized, lowerFirst, namesTitle, TOAST_TITLE_BUDGET, TOAST_TITLE_LIMIT } from './index';

const MORE = (count: number) => ` и\u00a0ещё\u00a0${count}`;

/**
 * #574: the title of a toast holds two lines (Toast.md, #571). Measured with Manrope 800 14px in the toast's column:
 * no title of 56 characters takes a third line even at 360px; 60 fit at 375px and 64 at 390px.
 */
describe('the names of a toast title (#571, #574)', () => {
  it('keeps the budget measured for two lines', () => {
    expect(TOAST_TITLE_BUDGET).toBe(56);
    expect(TOAST_TITLE_LIMIT).toBe(60);
  });

  it('names all when they fit', () => {
    expect(namesTitle('Не записал: ', ['машина', 'дом'])).toBe('Не записал: машина, дом');
  });

  it('names the ones that fit, then how many more', () => {
    const title = namesTitle('Не записал: ', ['машина', 'наушники', 'холодильник', 'стиральная машина', 'велосипед']);
    expect(title).toBe(`Не записал: машина, наушники, холодильник${MORE(2)}`);
    expect(title.length).toBeLessThanOrEqual(TOAST_TITLE_BUDGET);
  });

  it('cuts a long first name in the text, so «и ещё N» is seen', () => {
    const long = 'очень длинное название покупки в магазине у дома на углу возле остановки автобуса';
    const title = namesTitle('Не записал: ', [long, 'дом']);
    expect(title).toBe(`Не записал: очень длинное название покупки…${MORE(1)}`);
    expect(title.length).toBeLessThanOrEqual(TOAST_TITLE_BUDGET);
  });

  it('cuts a single long name too, at a word, without a short word or a space before the ellipsis', () => {
    const long = 'очень длинное название покупки в магазине у дома на углу возле остановки автобуса';
    const title = namesTitle('Без суммы, не записал: ', [long]);
    expect(title.length).toBeLessThanOrEqual(TOAST_TITLE_BUDGET);
    expect(title).toBe('Без суммы, не записал: очень длинное название покупки…');
    expect(namesTitle('Не записал: ', ['а'.repeat(70)])).toBe(`Не записал: ${'а'.repeat(43)}…`);
  });

  it('names one short hidden name instead of «и ещё 1»: a little over the budget still fits two lines', () => {
    const names = ['такси', 'обед', 'холодильник', 'велосипед'];
    expect(`Без суммы, не записал: ${names.join(', ')}`.length).toBeGreaterThan(TOAST_TITLE_BUDGET);
    expect(namesTitle('Без суммы, не записал: ', names)).toBe('Без суммы, не записал: такси, обед, холодильник, велосипед');
  });

  it('counts one hidden name that is not short', () => {
    const title = namesTitle('Без суммы, не записал: ', ['такси', 'обед', 'холодильник', 'стиральная машина']);
    expect(title).toBe(`Без суммы, не записал: такси, обед, холодильник${MORE(1)}`);
  });

  it('never loses a name silently and keeps to the budget, whatever the names', () => {
    const words = ['такси', 'обед', 'шуба', 'холодильник', 'стиральная машина', 'ноутбук для работы', 'курс английского языка онлайн'];
    for (let n = 1; n <= 7; n += 1) {
      for (let start = 0; start < words.length; start += 1) {
        const names = Array.from({ length: n }, (_, i) => words[(start + i * 3) % words.length]);
        const title = namesTitle('Не записал: ', names);
        // the one short name shown for «и ещё 1» may take the title up to the limit
        expect(title.length).toBeLessThanOrEqual(TOAST_TITLE_LIMIT);
        const more = title.match(/ и\u00a0ещё\u00a0(\d+)$/);
        const shown = title.slice('Не записал: '.length, more?.index).split(', ').length;
        expect(shown + Number(more?.[1] ?? 0)).toBe(n);
      }
    }
  });
});

describe('letter case', () => {
  it('raises and lowers the first letter only', () => {
    expect(capitalized('сумма больше')).toBe('Сумма больше');
    expect(lowerFirst('Машина BMW')).toBe('машина BMW');
    expect(capitalized('')).toBe('');
  });
});
