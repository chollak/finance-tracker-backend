import { describe, expect, it } from 'vitest';
import { capitalized, lowerFirst, namesTitle, TOAST_TITLE_BUDGET, TOAST_TITLE_LIMIT } from './index';

const MORE = (count: number) => ` и\u00a0ещё\u00a0${count}`;

/**
 * #574: the title of a toast holds two lines (Toast.md, #571). Measured on the real titles of `namesTitle` with
 * Manrope 800 14px in the toast's column: up to 54 characters none takes a third line at 360, 375 or 390px.
 */
describe('the names of a toast title (#571, #574)', () => {
  it('keeps the budget measured for two lines', () => {
    expect(TOAST_TITLE_BUDGET).toBe(52);
    expect(TOAST_TITLE_LIMIT).toBe(54);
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
    expect(title).toBe('Без суммы, не записал: очень длинное название…');
    expect(namesTitle('Не записал: ', ['а'.repeat(70)])).toBe(`Не записал: ${'а'.repeat(TOAST_TITLE_BUDGET - 13)}…`);
  });

  it('names one short hidden name instead of «и ещё 1»: a little over the budget still fits two lines', () => {
    const names = ['машина', 'наушники', 'холодильник', 'кондиционер'];
    const all = `Не записал: ${names.join(', ')}`;
    expect(all.length).toBeGreaterThan(TOAST_TITLE_BUDGET);
    expect(all.length).toBeLessThanOrEqual(TOAST_TITLE_LIMIT);
    expect(namesTitle('Не записал: ', names)).toBe(all);
  });

  it('counts one hidden name that is not short', () => {
    const title = namesTitle('Не записал: ', ['машина', 'наушники', 'холодильник', 'стиральная машина']);
    expect(title).toBe(`Не записал: машина, наушники, холодильник${MORE(1)}`);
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

describe('cutting a long name (#574)', () => {
  it('names one short name left over before it cuts a long first one, when the whole title is within the limit', () => {
    const names = ['очень длинное название покупки в зале', 'дом'];
    const all = `Не записал: ${names.join(', ')}`;
    expect(`Не записал: ${names[0]}${MORE(1)}`.length).toBeGreaterThan(TOAST_TITLE_BUDGET);
    expect(all.length).toBeLessThanOrEqual(TOAST_TITLE_LIMIT);
    expect(namesTitle('Не записал: ', names)).toBe(all);
  });

  it('never cuts an emoji in half', () => {
    const title = namesTitle('Не записал: ', ['🎁'.repeat(40)]);
    expect(title).toBe(`Не записал: ${'🎁'.repeat(Math.floor((TOAST_TITLE_BUDGET - 13) / 2))}…`);
    expect(title).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });

  it('takes a no-break space for the end of a word', () => {
    const name = ['телефон', 'iPhone', '15', 'Pro', 'Max', '256', 'ГБ', 'синий'].join('\u00a0');
    expect(namesTitle('Без суммы, не записал: ', [name])).toBe(
      `Без суммы, не записал: ${['телефон', 'iPhone', '15', 'Pro', 'Max'].join('\u00a0')}…`,
    );
  });

  it('cuts inside a word rather than keep less than half of the room', () => {
    const title = namesTitle('Не записал: ', [`ab ${'в'.repeat(70)}`]);
    expect(title).toBe(`Не записал: ab ${'в'.repeat(TOAST_TITLE_BUDGET - 16)}…`);
  });

  it('drops a comma before the ellipsis', () => {
    const head = 'а'.repeat(TOAST_TITLE_BUDGET - 16);
    expect(namesTitle('Не записал: ', [`${head}, ${'б'.repeat(30)}`])).toBe(`Не записал: ${head}…`);
  });
});

describe('letter case', () => {
  it('raises and lowers the first letter only', () => {
    expect(capitalized('сумма больше')).toBe('Сумма больше');
    expect(lowerFirst('Машина BMW')).toBe('машина BMW');
    expect(capitalized('')).toBe('');
  });
});
