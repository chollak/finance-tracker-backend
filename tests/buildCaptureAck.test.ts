import { buildCaptureAck } from '../src/modules/quickCapture/application/buildCaptureAck';
import { CapturedTransaction } from '../src/modules/quickCapture/domain/quickCaptureTypes';

const TODAY = '2026-09-02';

function captured(overrides: Partial<CapturedTransaction> = {}): CapturedTransaction {
  return {
    id: 'tx-1',
    amount: 18000,
    type: 'expense',
    semanticType: 'expense',
    category: 'Транспорт',
    description: 'такси',
    merchant: 'такси',
    date: TODAY,
    needsReview: false,
    countsAsRealExpense: true,
    ...overrides,
  };
}

describe('buildCaptureAck', () => {
  describe('nothing captured', () => {
    it('reports that no operation was found and offers no actions', () => {
      const ack = buildCaptureAck([], { today: TODAY });

      expect(ack.title).toBe('Не нашёл операцию');
      expect(ack.actions).toEqual([]);
      expect(ack.summary.length).toBeGreaterThan(0);
    });

    it('does not crash on an empty list without options', () => {
      expect(() => buildCaptureAck([])).not.toThrow();
    });
  });

  describe('single transaction', () => {
    it('shows dollars as dollars, with cents (FT-103)', () => {
      const ack = buildCaptureAck([captured({ amount: 55, currency: 'USD', description: 'наушники', category: 'Покупки' })], { today: TODAY });

      expect(ack.summary).toBe('Наушники · 55,00 USD · Покупки');
    });

    it('summarises label, grouped amount and category', () => {
      const ack = buildCaptureAck([captured()], { today: TODAY });

      expect(ack.title).toBe('Записал');
      expect(ack.summary).toBe('Такси · 18 000 сум · Транспорт');
      expect(ack.details).toBe('Сегодня');
      expect(ack.actions).toEqual(['edit', 'delete']);
    });

    it('marks income with a plus sign', () => {
      const ack = buildCaptureAck(
        [captured({ type: 'income', semanticType: 'income', category: 'Зарплата', description: 'зарплата', amount: 12_000_000, countsAsRealExpense: false })],
        { today: TODAY }
      );

      // The category is "Зарплата" too, so it is deduped away — see the label/category test below.
      expect(ack.summary).toBe('Зарплата · +12 000 000 сум');
      expect(ack.details).toBe('Сегодня');
    });

    it('warns that an own transfer does not count as an expense', () => {
      const ack = buildCaptureAck(
        [captured({ semanticType: 'own_transfer', category: 'Перевод', description: 'перевел на Alif', amount: 500000, countsAsRealExpense: false })],
        { today: TODAY }
      );

      expect(ack.summary).toBe('Перевел на Alif · 500 000 сум · Перевод');
      expect(ack.details).toBe('Сегодня · Не входит в расходы');
    });

    it('switches title and actions when the transaction needs review', () => {
      const ack = buildCaptureAck([captured({ needsReview: true })], { today: TODAY });

      expect(ack.title).toBe('Нужно проверить');
      expect(ack.actions).toEqual(['edit', 'delete', 'review']);
    });

    it('shows the raw date when the transaction is not from today', () => {
      const ack = buildCaptureAck([captured({ date: '2026-08-30' })], { today: TODAY });

      expect(ack.details).toBe('2026-08-30');
    });

    it('recognises today when the parser emits a full ISO timestamp', () => {
      expect(buildCaptureAck([captured({ date: `${TODAY}T14:33:00.000Z` })], { today: TODAY }).details)
        .toBe('Сегодня');

      expect(buildCaptureAck([captured({ date: `${TODAY}T09:05:00` })], { today: TODAY }).details)
        .toBe('Сегодня');
    });

    it('shows only the calendar day when an older transaction carries an ISO timestamp', () => {
      const ack = buildCaptureAck([captured({ date: '2026-08-30T21:15:00.000Z' })], { today: TODAY });

      expect(ack.details).toBe('2026-08-30');
    });

    it('keeps a non-ISO date untouched instead of guessing', () => {
      const ack = buildCaptureAck([captured({ date: 'вчера' })], { today: TODAY });

      expect(ack.details).toBe('вчера');
    });

    it('does not repeat the category when the label already is the category name', () => {
      expect(buildCaptureAck([captured({ category: 'Кофе', description: 'кофе', amount: 35000 })], { today: TODAY }).summary)
        .toBe('Кофе · 35 000 сум');

      expect(buildCaptureAck([captured({ category: 'Кофе', description: '  КОФЕ  ', amount: 35000 })], { today: TODAY }).summary)
        .toBe('КОФЕ · 35 000 сум');

      expect(buildCaptureAck([captured({ category: 'Кофе', description: undefined, merchant: 'Кофе', amount: 35000 })], { today: TODAY }).summary)
        .toBe('Кофе · 35 000 сум');
    });

    it('still shows the category when the label only differs from it', () => {
      expect(buildCaptureAck([captured({ category: 'Кофе', description: 'кофе с собой', amount: 35000 })], { today: TODAY }).summary)
        .toBe('Кофе с собой · 35 000 сум · Кофе');
    });

    it('falls back to the merchant, then to the category name, for the label', () => {
      expect(buildCaptureAck([captured({ description: undefined, merchant: 'яндекс' })], { today: TODAY }).summary)
        .toBe('Яндекс · 18 000 сум · Транспорт');

      expect(buildCaptureAck([captured({ description: undefined, merchant: undefined })], { today: TODAY }).summary)
        .toBe('Транспорт · 18 000 сум');
    });

    it('marks a category the AI guessed with «?», as the bot board does (FT-138)', () => {
      const guessed = { assumptions: [{ kind: 'category' as const, name: 'Покупки' }], category: 'Покупки' };

      expect(buildCaptureAck([captured({ ...guessed, description: 'Uzum', amount: 180000 })], { today: TODAY }).summary)
        .toBe('Uzum · 180 000 сум · Покупки?');
      // Without a note the category is the label, still marked
      expect(buildCaptureAck([captured({ ...guessed, description: undefined, merchant: undefined, amount: 180000 })], { today: TODAY }).summary)
        .toBe('Покупки? · 180 000 сум');
      // A note that is the category name stands for it, so it keeps the mark too
      expect(buildCaptureAck([captured({ ...guessed, description: 'покупки', amount: 180000 })], { today: TODAY }).summary)
        .toBe('Покупки? · 180 000 сум');
      // In a multi-record ack too, where the category is left out
      expect(buildCaptureAck([
        captured({ ...guessed, id: 'tx-1', description: 'покупки', amount: 180000 }),
        captured({ ...guessed, id: 'tx-2', description: 'Uzum', amount: 20000 }),
      ], { today: TODAY }).summary).toBe('Покупки? · 180 000 сум\nUzum · 20 000 сум');
      // A category the text gave carries no mark
      expect(buildCaptureAck([captured({ assumptions: [{ kind: 'account', name: 'Карта', reason: 'default' }] })], { today: TODAY }).summary)
        .toBe('Такси · 18 000 сум · Транспорт');
    });

    it('shows the category name as the record has it, without the old static ids (#308)', () => {
      expect(buildCaptureAck([captured({ category: 'Моя категория' })], { today: TODAY }).summary)
        .toBe('Такси · 18 000 сум · Моя категория');
      // «transport» is an id of the old dictionary: a record's category is a name now and is not looked up there
      expect(buildCaptureAck([captured({ category: 'transport' })], { today: TODAY }).summary)
        .toBe('Такси · 18 000 сум · transport');
    });
  });

  describe('multiple transactions', () => {
    it('counts the saved transactions and lists them one per line', () => {
      const ack = buildCaptureAck(
        [
          captured({ id: 'tx-1', description: 'кофе', amount: 35000, category: 'Кофе' }),
          captured({ id: 'tx-2', description: 'продукты', amount: 132000, category: 'Продукты' }),
        ],
        { today: TODAY }
      );

      expect(ack.title).toBe('Записал 2');
      expect(ack.summary).toBe('Кофе · 35 000 сум\nПродукты · 132 000 сум');
      expect(ack.actions).toEqual(['edit', 'delete']);
    });

    it('reports how many of the saved transactions need review', () => {
      const ack = buildCaptureAck(
        [
          captured({ id: 'tx-1', description: 'кофе', amount: 35000 }),
          captured({ id: 'tx-2', description: 'перевод', amount: 500000, needsReview: true }),
        ],
        { today: TODAY }
      );

      expect(ack.title).toBe('Записал 2 · 1 к проверке');
      expect(ack.actions).toEqual(['edit', 'delete', 'review']);
    });
  });

  describe('debts', () => {
    it('acknowledges a debt-only capture instead of claiming nothing was found', () => {
      const ack = buildCaptureAck([], { today: TODAY, debtsDetected: 1 });

      expect(ack.title).toBe('Записал долг');
      expect(ack.summary).toBe('Долгов записано: 1');
      expect(ack.actions).toEqual(['review']);
    });
  });

  describe('amount formatting', () => {
    it('groups thousands and keeps fractional amounts', () => {
      expect(buildCaptureAck([captured({ amount: 1500 })], { today: TODAY }).summary)
        .toBe('Такси · 1 500 сум · Транспорт');
      expect(buildCaptureAck([captured({ amount: 999 })], { today: TODAY }).summary)
        .toBe('Такси · 999 сум · Транспорт');
      expect(buildCaptureAck([captured({ amount: 1234.5 })], { today: TODAY }).summary)
        .toBe('Такси · 1 234,50 сум · Транспорт');
    });
  });

  describe('a transfer between own accounts made from the phrase (#763)', () => {
    const transfer = { id: 'm-1', fromAccount: 'Карта', toAccount: 'Наличные', amountMinor: 20000000, currency: 'UZS' as const, date: TODAY };

    it('is «Перевёл» with both accounts and the amount, not «Не нашёл»', () => {
      expect(buildCaptureAck([], { today: TODAY, transfers: [transfer] })).toEqual({
        title: 'Перевёл',
        summary: 'Карта → Наличные · 200 000 сум',
        details: 'Между вашими счетами — не входит в расходы',
        actions: [],
      });
    });

    it('dollars show cents', () => {
      expect(buildCaptureAck([], { today: TODAY, transfers: [{ ...transfer, currency: 'USD', amountMinor: 5000 }] }).summary)
        .toBe('Карта → Наличные · 50,00 USD');
    });
  });
});
