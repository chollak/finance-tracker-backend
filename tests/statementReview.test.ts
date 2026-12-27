import { Account } from '../src/modules/account/domain/account';
import { AccountMove } from '../src/modules/account/domain/accountMove';
import { Category } from '../src/modules/category/domain/category';
import { Transaction } from '../src/modules/transaction/domain/transactionEntity';
import { StatementOperation } from '../src/modules/statementImport/domain/statementOperation';
import { reviewStatement, ReviewData } from '../src/modules/statementImport/domain/reviewStatement';
import { assignClosest, Edge, MATCH_AMOUNT_TOLERANCE_MINOR, MATCH_WINDOW } from '../src/modules/statementImport/domain/operationMatching';
import { merchantKey } from '../src/modules/voiceProcessing/domain/lessonWords';

/**
 * #625: the review of a statement — what is already in Kapelka, what is new, what is a move between the user's own
 * accounts, what to ask and what to leave out. A pure function over the user's data; nothing is written.
 */

const USER = 'user-1';
const CARDS = [{ cardLast4: '4821', accountId: 'a-tbc' }, { cardLast4: '0937', accountId: 'a-uz' }];

const account = (id: string, name: string, extra: Partial<Account> = {}): Account => ({
  id, userId: USER, name, kind: 'card', currency: 'UZS', openingBalanceMinor: 0, openingDate: '2026-01-01', openingAt: null,
  isHidden: false, sortOrder: 0, ...extra,
});

const ACCOUNTS: Account[] = [
  account('a-tbc', 'Карта TBC'),
  account('a-uz', 'Uzcard'),
  account('a-cash', 'Наличные', { kind: 'cash' }),
  account('a-dep', 'Вклад'),
];

const category = (id: string, type: 'expense' | 'income', name: string, presetKey: string | null, extra: Partial<Category> = {}): Category => ({
  id, userId: USER, type, name, color: 'mist', isHidden: false, isOther: false, sortOrder: 0, presetKey, ...extra,
});

const CATEGORIES: Category[] = [
  category('c-groceries', 'expense', 'Продукты', 'groceries'),
  category('c-cafe', 'expense', 'Кафе', 'cafe'),
  category('c-transport', 'expense', 'Транспорт', 'transport'),
  category('c-hidden', 'expense', 'Старое', null, { isHidden: true }),
  category('c-other', 'expense', 'Другое', 'other', { isOther: true }),
  category('c-cashback', 'income', 'Кэшбэк', 'cashback'),
  category('c-interest', 'income', 'Проценты', 'interest'),
  category('c-refund', 'income', 'Возврат', 'refund'),
  category('c-other-income', 'income', 'Другое', 'other-income', { isOther: true }),
];

let opCounter = 0;
const op = (extra: Partial<StatementOperation> = {}): StatementOperation => {
  opCounter += 1;
  const status = extra.status ?? 'completed';
  return {
    source: 'tbc', externalId: `tbc:${4000000000 + opCounter}`, cardLast4: '4821', occurredAt: '2026-11-21T10:00:00+05:00',
    amountMinor: 18640000, currency: 'UZS', direction: 'debit', kind: 'purchase', merchant: 'KORZINKA CHILONZOR',
    pending: status === 'pending', status, statusLabel: '', ...extra,
  };
};

/** A record; `createdAt` is a moment in Tashkent time for readability. */
const record = (id: string, extra: Partial<Transaction> = {}): Transaction => ({
  id, userId: USER, accountId: 'a-tbc', amount: 186400, amountMinor: 18640000, currency: 'UZS', type: 'expense', date: '2026-11-21',
  createdAt: new Date('2026-11-21T10:01:00+05:00').toISOString(), source: 'apple_pay', merchant: 'KORZINKA', category: 'Продукты',
  categoryId: 'c-groceries', description: 'KORZINKA', ...extra,
});

const move = (id: string, extra: Partial<AccountMove> = {}): AccountMove => ({
  id, userId: USER, kind: 'transfer', fromAccountId: 'a-tbc', toAccountId: 'a-uz', fromAmountMinor: 50000000, toAmountMinor: 50000000,
  dealRateMinor: null, cbuRateMinor: null, date: '2026-11-26', note: null, createdAt: new Date('2026-11-26T10:30:00+05:00'),
  deletedAt: null, ...extra,
});

/** KORZINKA is a shop a correction taught: a purchase there is new without a question. */
const LEARNED = new Map([[merchantKey('KORZINKA CHILONZOR'), 'groceries']]);

const data = (extra: Partial<ReviewData> = {}): ReviewData => ({
  accounts: ACCOUNTS, records: [], moves: [], categories: CATEGORIES, learnedMerchants: LEARNED, links: new Map(), ...extra,
});

const at = (iso: string) => new Date(iso).toISOString();

describe('reviewStatement (#625)', () => {
  describe('already in Kapelka', () => {
    it('finds the Apple Pay record of the same account and amount written within minutes', () => {
      const payment = op();
      const review = reviewStatement({ operations: [payment], cards: CARDS }, data({ records: [record('r1')] }));
      expect(review.already).toEqual([
        { operation: payment, accountId: 'a-tbc', match: { kind: 'record', id: 'r1', source: 'apple_pay', by: 'time' } },
      ]);
      expect(review.new).toEqual([]);
    });

    it('finds a record of the same day written hours later (the bot in the evening) by its day', () => {
      const review = reviewStatement(
        { operations: [op()], cards: CARDS },
        data({ records: [record('r1', { source: 'telegram', createdAt: at('2026-11-21T21:40:00+05:00') })] })
      );
      expect(review.already[0].match).toEqual({ kind: 'record', id: 'r1', source: 'telegram', by: 'day' });
    });

    it('does not take a record of another account, amount or direction', () => {
      const review = reviewStatement(
        { operations: [op()], cards: CARDS },
        data({
          records: [
            record('r-account', { accountId: 'a-uz' }),
            record('r-amount', { amountMinor: 18640100 }),
            record('r-income', { type: 'income' }),
          ],
        })
      );
      expect(review.already).toEqual([]);
      expect(review.new).toHaveLength(1);
    });

    describe('the edges of the time window', () => {
      // A purchase at 23:00; the record written after midnight is dated the next day
      const late = () => op({ occurredAt: '2026-11-21T23:00:00+05:00' });
      const nextDay = (createdAt: string) => record('r1', { date: '2026-11-22', createdAt: at(createdAt) });

      it('takes a record of the next day written up to three hours after', () => {
        expect(MATCH_WINDOW.afterMs).toBe(3 * 60 * 60 * 1000);
        const review = reviewStatement({ operations: [late()], cards: CARDS }, data({ records: [nextDay('2026-11-22T02:00:00+05:00')] }));
        expect(review.already[0]?.match.by).toBe('time');
      });

      it('not a second later', () => {
        const review = reviewStatement({ operations: [late()], cards: CARDS }, data({ records: [nextDay('2026-11-22T02:00:01+05:00')] }));
        expect(review.already).toEqual([]);
        expect(review.new).toHaveLength(1);
      });

      // A purchase at 00:10 by the bank; the phone's record of the day before, written fifteen minutes earlier
      const early = () => op({ occurredAt: '2026-11-22T00:10:00+05:00' });
      const dayBefore = (createdAt: string) => record('r1', { date: '2026-11-21', createdAt: at(createdAt) });

      it('takes a record of the day before written up to fifteen minutes before', () => {
        expect(MATCH_WINDOW.beforeMs).toBe(15 * 60 * 1000);
        const review = reviewStatement({ operations: [early()], cards: CARDS }, data({ records: [dayBefore('2026-11-21T23:55:00+05:00')] }));
        expect(review.already[0]?.match.by).toBe('time');
      });

      it('not a second earlier: then only as the posting of the day before (#645)', () => {
        const review = reviewStatement({ operations: [early()], cards: CARDS }, data({ records: [dayBefore('2026-11-21T23:54:59+05:00')] }));
        expect(review.already[0]?.match.by).toBe('day');
      });

      it('never a record dated two days after the operation, whenever it was written', () => {
        const review = reviewStatement(
          { operations: [op()], cards: CARDS },
          data({ records: [record('r1', { date: '2026-11-23', createdAt: at('2026-11-21T10:01:00+05:00') })] })
        );
        expect(review.already).toEqual([]);
      });
    });

    describe('a row the bank dated by its posting (#645)', () => {
      // The purchase on the 21st at 10:00, posted by TBC (or Payme) on the 23rd just after midnight
      const posted = () => op({ occurredAt: '2026-11-23T00:16:00+05:00' });

      it('finds the Apple Pay record of the purchase two days before the posting', () => {
        expect(MATCH_WINDOW.recordPostingDays).toBe(5);
        const review = reviewStatement({ operations: [posted()], cards: CARDS }, data({ records: [record('r1')] }));
        expect(review.already[0]?.match).toEqual({ kind: 'record', id: 'r1', source: 'apple_pay', by: 'day' });
        expect(review.new).toEqual([]);
      });

      it('never a record an earlier load linked to another row of the same file kind (17.12.2026)', () => {
        // The gas paid on the 17th through Payme found the gas of the 15th, already linked to its own Payme row
        const payme = () => op({ source: 'payme', externalId: 'payme:abc:1', occurredAt: '2026-11-23T09:36:00+05:00' });
        const earlier = record('r1', { source: 'statement' });
        const fromPayme = reviewStatement({ operations: [payme()], cards: CARDS },
          data({ records: [earlier], linkedOperations: new Map([['r1', new Set(['payme:old:1'])]]) }));
        expect(fromPayme.already).toEqual([]);
        expect(fromPayme.new).toHaveLength(1);
        // A record a TBC row wrote is still the same purchase for its Payme copy
        const fromTbc = reviewStatement({ operations: [payme()], cards: CARDS },
          data({ records: [earlier], linkedOperations: new Map([['r1', new Set(['tbc:1'])]]) }));
        expect(fromTbc.already[0]?.match.id).toBe('r1');
      });

      describe('the posting that replaced the row an earlier load wrote (#990)', () => {
        const payme = (id: string, occurredAt: string, extra: Partial<StatementOperation> = {}) =>
          op({ source: 'payme', externalId: `payme:${id}:1`, occurredAt, ...extra });
        /** A row of another amount that shows the statement holds the day of the purchase. */
        const start = () => payme('start', '2026-11-20T09:00:00+05:00', { amountMinor: 100000 });
        const startRecord = record('r0', { amountMinor: 100000, date: '2026-11-20' });
        const night = () => payme('night', '2026-11-23T00:16:00+05:00');
        const old = (id = 'r1') => [id, new Set([`payme:old-${id}:1`])] as const;
        const review = (operations: StatementOperation[], extra: Partial<ReviewData>) => reviewStatement({ operations, cards: CARDS }, data({
          ...extra, records: [startRecord, ...(extra.records ?? [])],
          links: new Map([['payme:start:1', { kind: 'record', targetId: 'r0' }], ...(extra.links ?? [])]),
        }));
        const found = (result: ReturnType<typeof review>) => result.already.filter(item => item.match.by !== 'external_id').map(item => item.match.id);

        it.each(['apple_pay', 'statement'] as const)('is the purchase written as %s: its old row is gone', source => {
          const result = review([start(), night()], { records: [record('r1', { source })], linkedOperations: new Map([old()]) });
          expect(found(result)).toEqual(['r1']);
          expect(result.new).toEqual([]);
        });

        it('up to seven days after the purchase, not eight', () => {
          const early = payme('early', '2026-11-10T09:00:00+05:00', { amountMinor: 100000 });
          const on = (day: string) => review([start(), early, night()], {
            records: [record('r1', { date: day, createdAt: at(`${day}T10:01:00+05:00`) })], linkedOperations: new Map([old()]),
          });
          expect(found(on('2026-11-16'))).toContain('r1');
          expect(found(on('2026-11-15'))).not.toContain('r1');
        });

        it('not while the old row is still in the statement: two purchases', () => {
          const result = review([start(), payme('old-r1', '2026-11-21T10:00:00+05:00'), night()], {
            records: [record('r1')], links: new Map([['payme:old-r1:1', { kind: 'record', targetId: 'r1' }]]), linkedOperations: new Map([old()]),
          });
          expect(found(result)).toEqual([]);
          expect(result.new).toHaveLength(1);
        });

        it('never a purchase dated by day: the gas of the 17th is not the gas of the 15th (#986)', () => {
          const result = review([start(), payme('day', '2026-11-23T09:36:00+05:00')], { records: [record('r1')], linkedOperations: new Map([old()]) });
          expect(found(result)).toEqual([]);
          expect(result.new).toHaveLength(1);
        });

        it('closes one row by one record, and leaves the next equal purchase new', () => {
          const result = review([start(), night(), payme('next', '2026-11-24T00:16:00+05:00')], { records: [record('r1')], linkedOperations: new Map([old()]) });
          expect(result.already.find(item => item.match.id === 'r1')?.operation.externalId).toBe('payme:night:1');
          expect(result.new.map(item => item.operation.externalId)).toEqual(['payme:next:1']);
        });

        it('a second copy the user deleted keeps the purchase it repeated: the next one is new', () => {
          const result = review([start(), night(), payme('next', '2026-11-24T00:16:00+05:00')], {
            records: [record('r1')], links: new Map([['payme:night:1', { kind: 'record', targetId: 'deleted' }]]), linkedOperations: new Map([old()]),
          });
          expect(found(result)).toEqual([]);
          expect(result.new.map(item => item.operation.externalId)).toEqual(['payme:next:1']);
        });

        describe('when the statement begins after the purchase', () => {
          it('asks: the old row may be replaced or only out of the file', () => {
            const result = review([night()], { records: [record('r1')], linkedOperations: new Map([old()]) });
            expect(result.new).toEqual([]);
            expect(result.ask).toEqual([expect.objectContaining({ reason: 'maybe_bank_copy', accountId: 'a-tbc', category: expect.anything() })]);
          });

          it('does not ask when the record has its posting already', () => {
            const twice = review([night()], { records: [record('r1')], linkedOperations: new Map([['r1', new Set(['payme:a:1', 'payme:b:1'])]]) });
            expect(twice.new).toHaveLength(1);
            const posted = record('r1', { source: 'statement', createdAt: at('2026-11-21T00:20:00+05:00') });
            expect(review([night()], { records: [posted], linkedOperations: new Map([old()]) }).new).toHaveLength(1);
          });
        });
      });

      it('finds a record entered later for the day of the purchase (backdated)', () => {
        const backdated = record('r1', { source: 'telegram', createdAt: at('2026-11-25T19:00:00+05:00') });
        const review = reviewStatement({ operations: [posted()], cards: CARDS }, data({ records: [backdated] }));
        expect(review.already[0]?.match.id).toBe('r1');
      });

      it('up to five days before the posting, not six: a Visa purchase of Saturday is posted on Wednesday (#972)', () => {
        const at5 = record('r1', { date: '2026-11-18', createdAt: at('2026-11-18T10:01:00+05:00') });
        const at6 = record('r1', { date: '2026-11-17', createdAt: at('2026-11-17T10:01:00+05:00') });
        expect(reviewStatement({ operations: [posted()], cards: CARDS }, data({ records: [at5] })).already).toHaveLength(1);
        expect(reviewStatement({ operations: [posted()], cards: CARDS }, data({ records: [at6] })).already).toEqual([]);
      });

      it('never an Apple Pay record written hours after the posting: a later purchase, posted a night later (#972)', () => {
        // The posting of the 21st's ride at 00:16 on the 23rd; the ride of the 23rd itself at 09:00 is another one
        const later = record('r1', { date: '2026-11-23', createdAt: at('2026-11-23T09:00:00+05:00') });
        const own = record('r2', { date: '2026-11-21', createdAt: at('2026-11-21T09:00:00+05:00') });
        const ride = reviewStatement({ operations: [posted()], cards: CARDS }, data({ records: [later, own] }));
        expect(ride.already.map(item => item.match.id)).toEqual(['r2']);
        const alone = reviewStatement({ operations: [posted()], cards: CARDS }, data({ records: [later] }));
        expect(alone.already).toEqual([]);
        expect(alone.new).toHaveLength(1);
      });

      it('a record typed by hand later that day is still the purchase: it is written whenever the user gets to it', () => {
        const typed = record('r1', { source: 'telegram', date: '2026-11-23', createdAt: at('2026-11-23T21:00:00+05:00') });
        const review = reviewStatement({ operations: [posted()], cards: CARDS }, data({ records: [typed] }));
        expect(review.already[0]?.match.id).toBe('r1');
      });

      it('two equal purchases at one shop on days further apart than the posting are not glued', () => {
        const review = reviewStatement(
          { operations: [op({ occurredAt: '2026-11-28T18:00:00+05:00' })], cards: CARDS },
          data({ records: [record('r1', { date: '2026-11-21' })] })
        );
        expect(review.already).toEqual([]);
        expect(review.new).toHaveLength(1);
      });

      it('a transit tap written as «Проезд» with the fare of the phone (#734) is the bank\'s ride, not a new one', () => {
        // Wallet gave no amount at the turnstile: the phone wrote 2 500 сум «Проезд» for review; TBC posts the ride
        // after midnight under the operator's name
        const posting = op({ occurredAt: '2026-11-22T00:16:00+05:00', amountMinor: 250000, merchant: 'OOO AVTOMATLASHTIRILGAN T' });
        const tap = record('r-tap', {
          amountMinor: 250000, amount: 2500, merchant: 'Проезд', category: 'Транспорт', needsReview: true,
          date: '2026-11-21', createdAt: at('2026-11-21T08:38:00+05:00'),
        });
        const review = reviewStatement({ operations: [posting], cards: CARDS }, data({ records: [tap] }));
        expect(review.already.map(item => item.match.id)).toEqual(['r-tap']);
        expect(review.new).toEqual([]);
      });

      it('a record of the same day goes to its own row first: the posting of an earlier purchase does not take it', () => {
        // Payme shows the ride of 08:32 on the 22nd at once, and the posting of a ride of the 21st after midnight
        const ride = op({ occurredAt: '2026-11-22T08:32:00+05:00', amountMinor: 250000, merchant: 'METRO' });
        const posting = op({ occurredAt: '2026-11-22T00:16:00+05:00', amountMinor: 250000, merchant: 'METRO' });
        const records = [
          record('r-today', { amountMinor: 250000, date: '2026-11-22', createdAt: at('2026-11-22T08:32:10+05:00') }),
          record('r-yesterday', { amountMinor: 250000, date: '2026-11-21', createdAt: at('2026-11-21T18:48:10+05:00') }),
        ];
        const review = reviewStatement({ operations: [ride, posting], cards: CARDS }, data({ records }));
        expect(review.already.map(item => [item.operation.externalId, item.match.id])).toEqual([
          [ride.externalId, 'r-today'],
          [posting.externalId, 'r-yesterday'],
        ]);
      });

      it('one record and two rows: the record goes to the row of its day, the posting is new', () => {
        const ride = op({ occurredAt: '2026-11-22T08:32:00+05:00' });
        const posting = op({ occurredAt: '2026-11-23T00:16:00+05:00' });
        const review = reviewStatement(
          { operations: [posting, ride], cards: CARDS },
          data({ records: [record('r1', { date: '2026-11-22', createdAt: at('2026-11-22T08:32:10+05:00') })] })
        );
        expect(review.already.map(item => item.operation.externalId)).toEqual([ride.externalId]);
        expect(review.new.map(item => item.operation.externalId)).toEqual([posting.externalId]);
      });
    });

    it('two equal purchases in a row each find their own record', () => {
      const first = op({ occurredAt: '2026-11-21T10:00:00+05:00' });
      const second = op({ occurredAt: '2026-11-21T10:05:00+05:00' });
      const records = [
        record('r-second', { createdAt: at('2026-11-21T10:05:20+05:00') }),
        record('r-first', { createdAt: at('2026-11-21T10:00:20+05:00') }),
      ];
      const review = reviewStatement({ operations: [first, second], cards: CARDS }, data({ records }));
      expect(review.already.map(item => [item.operation.externalId, item.match.id])).toEqual([
        [first.externalId, 'r-first'],
        [second.externalId, 'r-second'],
      ]);
    });

    it('two equal purchases and one record: the closer one is already there, the other is new', () => {
      const first = op({ occurredAt: '2026-11-21T10:00:00+05:00' });
      const second = op({ occurredAt: '2026-11-21T10:05:00+05:00' });
      const review = reviewStatement(
        { operations: [first, second], cards: CARDS },
        data({ records: [record('r1', { createdAt: at('2026-11-21T10:05:20+05:00') })] })
      );
      expect(review.already.map(item => item.operation.externalId)).toEqual([second.externalId]);
      expect(review.new.map(item => item.operation.externalId)).toEqual([first.externalId]);
    });

    it('a match by time comes before a closer match by day', () => {
      // The record of 14:30 is 20 minutes from the purchase of 14:50 — but written before it, so only by its day; it is
      // 2.5 hours after the purchase of 12:00, within the window
      const afternoon = op({ occurredAt: '2026-11-21T14:50:00+05:00' });
      const noon = op({ occurredAt: '2026-11-21T12:00:00+05:00' });
      const review = reviewStatement(
        { operations: [afternoon, noon], cards: CARDS },
        data({ records: [record('r1', { createdAt: at('2026-11-21T14:30:00+05:00') })] })
      );
      expect(review.already.map(item => [item.operation.externalId, item.match.by])).toEqual([[noon.externalId, 'time']]);
    });

    it('the matching itself puts every match by time before any by day, whatever the gaps (#636)', () => {
      // Through the window a match by day written after the purchase is always farther than one by time (over 3 hours
      // against 3 at most), so only the order itself shows the rule: a farther match by time wins a closer one by day
      const edges: Edge[] = [
        { operation: 0, candidate: 'r1', closeness: { by: 'day', gapMs: 30 * 60 * 1000 } },
        { operation: 1, candidate: 'r1', closeness: { by: 'time', gapMs: 2 * 60 * 60 * 1000 } },
      ];
      expect([...assignClosest(edges).keys()]).toEqual([1]);
    });

    it('by day, a record written after the purchase before one written before it', () => {
      // Coffee at 09:00 and at 19:00, one record in the bot at 14:30: the morning's, though the evening is closer
      const morning = op({ occurredAt: '2026-11-21T09:00:00+05:00' });
      const evening = op({ occurredAt: '2026-11-21T19:00:00+05:00' });
      const review = reviewStatement(
        { operations: [morning, evening], cards: CARDS },
        data({ records: [record('r1', { source: 'telegram', createdAt: at('2026-11-21T14:30:00+05:00') })] })
      );
      expect(review.already.map(item => item.operation.externalId)).toEqual([morning.externalId]);
      expect(review.new.map(item => item.operation.externalId)).toEqual([evening.externalId]);
    });

    it('at an equal gap, the purchase with nowhere else to go takes the record', () => {
      // 23:50 and 00:20 are both 15 minutes from the record of 00:05; only 23:50 has another record, of its day
      const lateNight = op({ occurredAt: '2026-11-21T23:50:00+05:00' });
      const afterMidnight = op({ occurredAt: '2026-11-22T00:20:00+05:00' });
      const records = [
        record('r-midnight', { date: '2026-11-22', createdAt: at('2026-11-22T00:05:00+05:00') }),
        record('r-evening', { date: '2026-11-21', createdAt: at('2026-11-21T20:00:00+05:00'), source: 'telegram' }),
      ];
      const review = reviewStatement({ operations: [lateNight, afterMidnight], cards: CARDS }, data({ records }));
      expect(review.already.map(item => [item.operation.externalId, item.match.id])).toEqual([
        [lateNight.externalId, 'r-evening'],
        [afterMidnight.externalId, 'r-midnight'],
      ]);
      expect(review.new).toEqual([]);
    });

    it('matches a purchase in dollars by its dollar amount when the record kept dollars', () => {
      const dollars = op({ amountMinor: 5800000, originalAmount: 4.5, originalCurrency: 'USD' });
      const review = reviewStatement(
        { operations: [dollars], cards: CARDS },
        data({ records: [record('r1', { currency: 'USD', amountMinor: 450 })] })
      );
      expect(review.already[0]?.match.id).toBe('r1');
    });

    it('takes an operation written by an earlier load of the statement by its id, and its record closes nothing else', () => {
      const loaded = op();
      const another = op();
      const review = reviewStatement(
        { operations: [loaded, another], cards: CARDS },
        data({ records: [record('r1')], links: new Map([[loaded.externalId, { kind: 'record', targetId: 'r1' }]]) })
      );
      expect(review.already).toEqual([
        { operation: loaded, accountId: 'a-tbc', match: { kind: 'record', id: 'r1', source: 'apple_pay', by: 'external_id' } },
      ]);
      expect(review.new.map(item => item.operation.externalId)).toEqual([another.externalId]);
    });

    it('takes a transfer by card number the bot wrote as an expense', () => {
      const transfer = op({ kind: 'card_transfer', merchant: 'ALISHER K', amountMinor: 50000000 });
      const review = reviewStatement(
        { operations: [transfer], cards: CARDS },
        data({ records: [record('r1', { amountMinor: 50000000, source: 'telegram', createdAt: at('2026-11-21T12:00:00+05:00') })] })
      );
      expect(review.already[0]?.match).toMatchObject({ kind: 'record', id: 'r1' });
    });

    it('takes both rows of a pair of own cards as the move already written', () => {
      const out = op({ kind: 'own_transfer', occurredAt: '2026-11-26T10:02:00+05:00', amountMinor: 50000000 });
      const into = op({ kind: 'own_transfer', cardLast4: '0937', direction: 'credit', occurredAt: '2026-11-26T10:02:00+05:00', amountMinor: 50000000 });
      const review = reviewStatement({ operations: [out, into], cards: CARDS }, data({ moves: [move('m1')] }));
      expect(review.already.map(item => item.match)).toEqual([
        { kind: 'move', id: 'm1', source: null, by: 'time' },
        { kind: 'move', id: 'm1', source: null, by: 'time' },
      ]);
      expect(review.transfer).toEqual([]);
      // One move, though two rows found it: counted once, its amount where the transfers keep theirs (#636)
      expect(review.summary.already).toEqual({ count: 1, rows: 2, debitMinor: 50000000, creditMinor: 0, sources: [] });
    });

    it('counts a move by its debit row though the credit row comes first (#635)', () => {
      const out = op({ kind: 'own_transfer', occurredAt: '2026-11-26T10:02:00+05:00', amountMinor: 50000000 });
      const into = op({ kind: 'own_transfer', cardLast4: '0937', direction: 'credit', occurredAt: '2026-11-26T10:02:00+05:00', amountMinor: 50000000 });
      const review = reviewStatement({ operations: [into, out], cards: CARDS }, data({ moves: [move('m1')] }));
      expect(review.already.map(item => item.match.id)).toEqual(['m1', 'm1']);
      expect(review.summary.already).toEqual({ count: 1, rows: 2, debitMinor: 50000000, creditMinor: 0, sources: [] });
    });
  });

  describe('new', () => {
    it('guesses the category a correction taught for this merchant, surely', () => {
      const review = reviewStatement(
        { operations: [op()], cards: CARDS },
        data()
      );
      expect(review.new).toEqual([
        {
          operation: expect.objectContaining({ merchant: 'KORZINKA CHILONZOR' }),
          accountId: 'a-tbc',
          type: 'expense',
          category: { id: 'c-groceries', name: 'Продукты', color: 'mist', by: 'lesson', sure: true },
        },
      ]);
    });

    it('else the category of the user\'s earlier records at the merchant: sure after two, a guess after one', () => {
      const evos = op({ merchant: 'EVOS MUSTAQILLIK', amountMinor: 6400000 });
      const earlier = (id: string, date: string) =>
        record(id, { merchant: 'Evos Mustaqillik', categoryId: 'c-cafe', amountMinor: 5000000, date, createdAt: at(`${date}T12:00:00+05:00`) });

      const once = reviewStatement({ operations: [evos], cards: CARDS }, data({ records: [earlier('r1', '2026-10-01')] }));
      expect(once.new[0].category).toMatchObject({ id: 'c-cafe', by: 'history', sure: false });

      const twice = reviewStatement({ operations: [evos], cards: CARDS }, data({ records: [earlier('r1', '2026-10-01'), earlier('r2', '2026-10-05')] }));
      expect(twice.new[0].category).toMatchObject({ id: 'c-cafe', by: 'history', sure: true });
    });

    it('learns from the records this very statement found: the same merchant of the bank', () => {
      // The Apple Pay record names the shop its own way; the bank row found it, so the bank's name now points at its category
      const found = op({ merchant: 'EVOS MUSTAQILLIK 12', amountMinor: 6400000 });
      const another = op({ merchant: 'EVOS MUSTAQILLIK 12', amountMinor: 3000000, occurredAt: '2026-11-22T13:00:00+05:00' });
      const review = reviewStatement(
        { operations: [found, another], cards: CARDS },
        data({ records: [record('r1', { merchant: 'EVOS', amountMinor: 6400000, categoryId: 'c-cafe' })] })
      );
      expect(review.already).toHaveLength(1);
      expect(review.new[0].category).toMatchObject({ id: 'c-cafe', by: 'history', sure: false });
    });

    it('one record is one record, though the bank adds the number of the branch', () => {
      // «Makro» and «MAKRO 12» are one merchant: the record found is not counted twice
      const found = op({ merchant: 'MAKRO 12', amountMinor: 6400000 });
      const another = op({ merchant: 'MAKRO 15', amountMinor: 3000000, occurredAt: '2026-11-22T13:00:00+05:00' });
      const review = reviewStatement(
        { operations: [found, another], cards: CARDS },
        data({ records: [record('r1', { merchant: 'Makro', amountMinor: 6400000, categoryId: 'c-cafe' })] })
      );
      expect(review.new[0].category).toMatchObject({ id: 'c-cafe', by: 'history', sure: false });
    });

    it('does not guess a hidden category', () => {
      const review = reviewStatement(
        { operations: [op({ merchant: 'OLD SHOP' })], cards: CARDS },
        data({ records: [record('r1', { merchant: 'OLD SHOP', categoryId: 'c-hidden', date: '2026-10-01', createdAt: at('2026-10-01T10:00:00Z') })] })
      );
      expect(review.ask).toEqual([expect.objectContaining({ reason: 'no_category', category: null })]);
    });

    it('cashback and interest are income in their own categories', () => {
      const cashback = op({ kind: 'cashback', direction: 'credit', merchant: '', amountMinor: 1250000 });
      const interest = op({ kind: 'interest', direction: 'credit', merchant: '', amountMinor: 300000 });
      const review = reviewStatement({ operations: [cashback, interest], cards: CARDS }, data());
      expect(review.new.map(item => [item.type, item.category.id, item.category.by, item.category.sure])).toEqual([
        ['income', 'c-cashback', 'kind', true],
        ['income', 'c-interest', 'kind', true],
      ]);
    });

    it('money back for a purchase is income, «Возврат?» as a guess', () => {
      const refund = op({ direction: 'credit', merchant: 'TEXNOMART' });
      const review = reviewStatement({ operations: [refund], cards: CARDS }, data());
      expect(review.new[0]).toMatchObject({ type: 'income', category: { id: 'c-refund', by: 'kind', sure: false } });
    });
  });

  describe('moves between the user\'s accounts', () => {
    it('pairs a debit of one card with a credit of another for the same amount within minutes', () => {
      const out = op({ kind: 'card_transfer', occurredAt: '2026-11-26T10:02:00+05:00', amountMinor: 50000000, merchant: 'SAPAEV S' });
      const into = op({ kind: 'card_transfer', cardLast4: '0937', direction: 'credit', occurredAt: '2026-11-26T10:03:00+05:00', amountMinor: 50000000 });
      const review = reviewStatement({ operations: [into, out], cards: CARDS }, data());
      expect(review.transfer).toEqual([
        {
          operations: [out, into], fromAccountId: 'a-tbc', toAccountId: 'a-uz', amountMinor: 50000000, currency: 'UZS',
          occurredAt: out.occurredAt, reason: 'pair',
        },
      ]);
      expect(review.ask).toEqual([]);
    });

    it('does not pair rows further apart than the pairing window, nor on the same account', () => {
      const out = op({ kind: 'card_transfer', occurredAt: '2026-11-26T10:00:00+05:00', amountMinor: 50000000 });
      const late = op({ kind: 'card_transfer', cardLast4: '0937', direction: 'credit', occurredAt: '2026-11-26T10:10:01+05:00', amountMinor: 50000000 });
      const sameCard = op({ kind: 'card_transfer', direction: 'credit', occurredAt: '2026-11-26T10:01:00+05:00', amountMinor: 50000000 });
      const review = reviewStatement({ operations: [out, late, sameCard], cards: CARDS }, data());
      expect(MATCH_WINDOW.pairMs).toBe(10 * 60 * 1000);
      expect(review.transfer).toEqual([]);
      expect(review.ask.map(item => item.reason)).toEqual(['card_transfer', 'card_transfer', 'card_transfer']);
    });

    describe('amounts a little apart (#643): the two banks round a transfer differently', () => {
      const out = (amountMinor: number, time = '10:02') =>
        op({ kind: 'card_transfer', occurredAt: `2026-11-26T${time}:00+05:00`, amountMinor });
      const into = (amountMinor: number, time = '10:03') =>
        op({ source: 'payme', externalId: `payme:0123456789abcdef0123:${amountMinor}${time.replace(':', '')}`, kind: 'own_transfer', cardLast4: '0937', direction: 'credit', occurredAt: `2026-11-26T${time}:00+05:00`, amountMinor });

      it('pairs rows one тийин apart into one move of the debit\'s amount', () => {
        const debit = out(50000007);
        const credit = into(50000006);
        const review = reviewStatement({ operations: [credit, debit], cards: CARDS }, data());
        expect(review.transfer).toEqual([
          {
            operations: [debit, credit], fromAccountId: 'a-tbc', toAccountId: 'a-uz', amountMinor: 50000007, currency: 'UZS',
            occurredAt: debit.occurredAt, reason: 'pair',
          },
        ]);
        expect(review.ask).toEqual([]);
        expect(review.summary.transfer).toEqual({ count: 1, debitMinor: 50000007, creditMinor: 0 });
      });

      it('up to one сум apart, not more', () => {
        expect(MATCH_AMOUNT_TOLERANCE_MINOR).toBe(100);
        const pairOf = (debitMinor: number, creditMinor: number) =>
          reviewStatement({ operations: [out(debitMinor), into(creditMinor)], cards: CARDS }, data()).transfer.length;
        expect(pairOf(50000000, 50000100)).toBe(1);
        expect(pairOf(50000100, 50000000)).toBe(1);
        expect(pairOf(50000000, 50000101)).toBe(0);
        expect(pairOf(50000200, 50000000)).toBe(0);
      });

      it('of two credits close in amount, the closer amount, then the closer moment', () => {
        const debit = out(50000007);
        const nearInTime = into(50000000, '10:02');
        const nearInAmount = into(50000006, '10:08');
        const review = reviewStatement({ operations: [debit, nearInTime, nearInAmount], cards: CARDS }, data());
        expect(review.transfer.map(item => item.operations)).toEqual([[debit, nearInAmount]]);

        const early = into(50000006, '10:09');
        const close = into(50000008, '10:03');
        const tied = reviewStatement({ operations: [debit, early, close], cards: CARDS }, data());
        expect(tied.transfer.map(item => item.operations)).toEqual([[debit, close]]);
      });

      it('an exact pair is not taken by a near one', () => {
        const first = out(50000000, '10:00');
        const second = out(50000050, '10:01');
        const exactFirst = into(50000000, '10:01');
        const exactSecond = into(50000050, '10:00');
        const review = reviewStatement({ operations: [first, second, exactFirst, exactSecond], cards: CARDS }, data());
        expect(review.transfer.map(item => item.operations)).toEqual([[first, exactFirst], [second, exactSecond]]);
      });

      it('a move already written finds the credit a тийин off its amount', () => {
        const credit = op({ kind: 'own_transfer', cardLast4: '0937', direction: 'credit', occurredAt: '2026-11-26T10:30:00+05:00', amountMinor: 49999999 });
        const review = reviewStatement({ operations: [credit], cards: CARDS }, data({ moves: [move('m1')] }));
        expect(review.already.map(item => item.match)).toEqual([{ kind: 'move', id: 'm1', source: null, by: 'time' }]);
        const far = op({ kind: 'own_transfer', cardLast4: '0937', direction: 'credit', occurredAt: '2026-11-26T10:30:00+05:00', amountMinor: 49999899 });
        expect(reviewStatement({ operations: [far], cards: CARDS }, data({ moves: [move('m1')] })).already).toEqual([]);
      });
    });

    it('a cash withdrawal moves the money to the cash account', () => {
      const withdrawal = op({ kind: 'cash_withdrawal', amountMinor: 100000000, merchant: 'ATM' });
      const review = reviewStatement({ operations: [withdrawal], cards: CARDS }, data());
      expect(review.transfer).toEqual([
        expect.objectContaining({ fromAccountId: 'a-tbc', toAccountId: 'a-cash', reason: 'cash_withdrawal', operations: [withdrawal] }),
      ]);
    });

    it('without one cash account a withdrawal is a question', () => {
      const withdrawal = op({ kind: 'cash_withdrawal' });
      const none = reviewStatement({ operations: [withdrawal], cards: CARDS }, data({ accounts: ACCOUNTS.filter(a => a.kind !== 'cash') }));
      expect(none.ask).toEqual([expect.objectContaining({ reason: 'no_counterpart' })]);
      const two = reviewStatement(
        { operations: [withdrawal], cards: CARDS },
        data({ accounts: [...ACCOUNTS, account('a-cash2', 'Сейф', { kind: 'cash' })] })
      );
      expect(two.ask).toEqual([expect.objectContaining({ reason: 'no_counterpart' })]);
    });

    it('money from the deposit comes from the deposit account', () => {
      const fromDeposit = op({ kind: 'deposit_transfer', direction: 'credit', amountMinor: 40000000 });
      const review = reviewStatement({ operations: [fromDeposit], cards: CARDS }, data());
      expect(review.transfer).toEqual([
        expect.objectContaining({ fromAccountId: 'a-dep', toAccountId: 'a-tbc', reason: 'deposit' }),
      ]);
    });

    it('an own transfer without its pair asks for the other account', () => {
      const review = reviewStatement({ operations: [op({ kind: 'own_transfer' })], cards: CARDS }, data());
      expect(review.ask).toEqual([expect.objectContaining({ reason: 'no_counterpart' })]);
    });
  });

  describe('questions', () => {
    it('a transfer by card number: a spending or a move?', () => {
      const review = reviewStatement({ operations: [op({ kind: 'card_transfer', merchant: '' })], cards: CARDS }, data());
      expect(review.ask).toEqual([expect.objectContaining({ reason: 'card_transfer', accountId: 'a-tbc' })]);
    });

    it('a purchase whose category is not guessed', () => {
      const review = reviewStatement({ operations: [op({ merchant: 'OOO ALFA TRADE' })], cards: CARDS }, data());
      expect(review.ask).toEqual([expect.objectContaining({ reason: 'no_category', category: null })]);
    });

    it('a card without an account, and a row without a card', () => {
      const review = reviewStatement({ operations: [op({ cardLast4: '7710' }), op({ cardLast4: null })], cards: CARDS }, data());
      expect(review.ask.map(item => [item.reason, item.accountId])).toEqual([['no_account', null], ['no_account', null]]);
    });

    it('a row of a kind the parser did not name', () => {
      const review = reviewStatement({ operations: [op({ kind: 'other', direction: 'credit' })], cards: CARDS }, data());
      expect(review.ask).toEqual([expect.objectContaining({ reason: 'unknown_kind' })]);
    });

    it('a card mapped to a dollar account', () => {
      const review = reviewStatement(
        { operations: [op()], cards: [{ cardLast4: '4821', accountId: 'a-usd' }] },
        data({ accounts: [...ACCOUNTS, account('a-usd', 'Доллары', { currency: 'USD' })] })
      );
      expect(review.ask).toEqual([expect.objectContaining({ reason: 'currency', accountId: 'a-usd' })]);
    });
  });

  describe('left out', () => {
    it('«Ожидается» and a row the bank declined', () => {
      const pending = op({ status: 'pending', statusLabel: 'Ожидается' });
      const declined = op({ status: 'other', statusLabel: 'Отклонено' });
      const review = reviewStatement({ operations: [pending, declined], cards: CARDS }, data({ records: [record('r1')] }));
      expect(review.skip).toEqual([
        { operation: pending, reason: 'pending' },
        { operation: declined, reason: 'not_completed' },
      ]);
      expect(review.already).toEqual([]);
    });

    describe('Payme rows of a card whose bank statement is loaded too', () => {
      // The bank's rows of 4821 cover 03.11–16.11
      const bankRows = () => [
        op({ occurredAt: '2026-11-03T10:00:00+05:00', amountMinor: 1000000 }),
        op({ occurredAt: '2026-11-10T10:00:00+05:00', amountMinor: 2000000 }),
        op({ occurredAt: '2026-11-16T18:00:00+05:00', amountMinor: 3000000 }),
      ];
      let paymeCounter = 0;
      const payme = (day: string, amountMinor: number) => {
        paymeCounter += 1;
        return op({ source: 'payme', externalId: `payme:0123456789abcdef0123:${paymeCounter}`, occurredAt: `${day}T12:00:00+05:00`, amountMinor });
      };
      const groupsOf = (rows: StatementOperation[], bank = bankRows()) => {
        const review = reviewStatement({ operations: [...bank, ...rows], cards: CARDS }, data());
        return rows.map(row => review.skip.find(item => item.operation === row)?.reason
          ?? review.ask.find(item => item.operation === row)?.reason
          ?? (review.new.some(item => item.operation === row) ? 'new' : 'other'));
      };

      it('is a copy when a bank row of its own is found: same amount, the bank dated that day or up to three days before', () => {
        expect(MATCH_WINDOW.postingDays).toBe(3);
        expect(groupsOf([payme('2026-11-10', 2000000)])).toEqual(['bank_statement_copy']);
        // The last purchase of the statement, posted two days later — after the statement's last day
        expect(groupsOf([payme('2026-11-18', 3000000)])).toEqual(['bank_statement_copy']);
        expect(groupsOf([payme('2026-11-19', 3000000)])).toEqual(['bank_statement_copy']);
      });

      it('is not a copy of a bank row dated after it, nor more than three days before it', () => {
        expect(groupsOf([payme('2026-11-09', 2000000)])).toEqual(['maybe_bank_copy']);
        expect(groupsOf([payme('2026-11-20', 3000000)])).toEqual(['new']);
      });

      it('the posting of a purchase the statement does not hold is asked: bought 01.11, the statement from 03.11', () => {
        expect(groupsOf([payme('2026-11-03', 4000000)])).toEqual(['maybe_bank_copy']);
      });

      it('without a bank row of its own: asked within the statement\'s days and three days around them, the card\'s own further', () => {
        const days = ['2026-10-30', '2026-10-31', '2026-11-08', '2026-11-19', '2026-11-20'];
        expect(groupsOf(days.map(day => payme(day, 5000000)))).toEqual(['new', 'maybe_bank_copy', 'maybe_bank_copy', 'maybe_bank_copy', 'new']);
      });

      it('one bank row closes one Payme row: of three equal Payme rows and two bank rows, one is asked', () => {
        const bank = [
          op({ occurredAt: '2026-11-10T09:00:00+05:00', amountMinor: 2000000 }),
          op({ occurredAt: '2026-11-10T19:00:00+05:00', amountMinor: 2000000 }),
        ];
        const rows = [payme('2026-11-10', 2000000), payme('2026-11-11', 2000000), payme('2026-11-11', 2000000)];
        expect(groupsOf(rows, bank).sort()).toEqual(['bank_statement_copy', 'bank_statement_copy', 'maybe_bank_copy']);
      });

      it('is a copy of a bank row up to one сум apart (#643), the closer amount first', () => {
        expect(groupsOf([payme('2026-11-10', 2000001)])).toEqual(['bank_statement_copy']);
        expect(groupsOf([payme('2026-11-10', 2000101)])).toEqual(['maybe_bank_copy']);
        const bank = [
          op({ occurredAt: '2026-11-10T11:59:00+05:00', amountMinor: 2000050 }),
          op({ occurredAt: '2026-11-10T09:00:00+05:00', amountMinor: 2000000 }),
        ];
        const exact = payme('2026-11-10', 2000000);
        const review = reviewStatement({ operations: [...bank, exact], cards: CARDS }, data());
        // The exact bank row is further in time, still it is the copy's: the other bank row stays the card's own
        expect(review.skip.map(item => item.operation)).toEqual([exact]);
        expect(review.new.map(item => item.operation)).toEqual(bank);
      });

      it('is a copy only of a bank row of the same direction', () => {
        const refund = op({ source: 'payme', externalId: 'payme:0123456789abcdef0123:refund', occurredAt: '2026-11-10T12:00:00+05:00', amountMinor: 2000000, direction: 'credit' });
        expect(groupsOf([refund])).toEqual(['maybe_bank_copy']);
      });

      describe('written before (the ledger of #626)', () => {
        it('Q1: a Payme row written before is already there, not a question, when the bank statement comes later', () => {
          const written = payme('2026-11-17', 4000000);
          const review = reviewStatement(
            { operations: [...bankRows(), written], cards: CARDS },
            data({ links: new Map([[written.externalId, { kind: 'record', targetId: 'r-payme' }]]) })
          );
          expect(review.already).toEqual([
            { operation: written, accountId: 'a-tbc', match: { kind: 'record', id: 'r-payme', source: null, by: 'external_id' } },
          ]);
          expect(review.ask).toEqual([]);
        });

        it('Q2: a bank row whose Payme copy was written before is already there through the copy: nothing new', () => {
          const bank = bankRows();
          const copy = payme('2026-11-11', 2000000);
          const review = reviewStatement(
            { operations: [...bank, copy], cards: CARDS },
            data({ links: new Map([[copy.externalId, { kind: 'record', targetId: 'r-payme' }]]) })
          );
          const viaCopy = review.already.filter(item => item.match.id === 'r-payme').map(item => item.operation);
          expect(viaCopy).toEqual([bank[1], copy]);
          expect(review.new.map(item => item.operation)).toEqual([bank[0], bank[2]]);
          expect(review.skip).toEqual([]);
          // «Записаны раньше» counts the purchase once, not the bank row and its copy apart (#636)
          expect(review.summary.already).toEqual({ count: 1, rows: 2, debitMinor: 2000000, creditMinor: 0, sources: [] });
        });

        it('a record deleted since, found by the bank row and by its Payme copy, counts once with no source (#635)', () => {
          const bank = bankRows();
          const copy = payme('2026-11-11', 2000000);
          // Both rows are in the ledger; the record they point to is gone from the user's records
          const links = new Map([
            [bank[1].externalId, { kind: 'record' as const, targetId: 'r-deleted' }],
            [copy.externalId, { kind: 'record' as const, targetId: 'r-deleted' }],
          ]);
          const review = reviewStatement({ operations: [...bank, copy], cards: CARDS }, data({ links }));
          expect(review.already.map(item => item.match)).toEqual([
            { kind: 'record', id: 'r-deleted', source: null, by: 'external_id' },
            { kind: 'record', id: 'r-deleted', source: null, by: 'external_id' },
          ]);
          expect(review.summary.already).toEqual({ count: 1, rows: 2, debitMinor: 2000000, creditMinor: 0, sources: [] });
        });

        it('an operation in the ledger is already there whatever its state', () => {
          const pending = op({ status: 'pending' });
          const review = reviewStatement(
            { operations: [pending], cards: CARDS },
            data({ links: new Map([[pending.externalId, { kind: 'record', targetId: 'r1' }]]), records: [record('r1')] })
          );
          expect(review.already).toEqual([expect.objectContaining({ match: { kind: 'record', id: 'r1', source: 'apple_pay', by: 'external_id' } })]);
          expect(review.skip).toEqual([]);
        });
      });
    });

    it('Payme rows of the other cards are not copies', () => {
      const bank = op();
      const copy = op({ source: 'payme', externalId: 'payme:0123456789abcdef0123:1', occurredAt: '2026-11-21T23:00:00+05:00' });
      const uzcard = op({ source: 'payme', externalId: 'payme:0123456789abcdef9999:1', cardLast4: '0937', merchant: 'YANDEX GO', amountMinor: 2750000 });
      const review = reviewStatement(
        { operations: [bank, copy, uzcard], cards: CARDS },
        data({ learnedMerchants: new Map([[merchantKey('YANDEX GO'), 'transport'], [merchantKey('KORZINKA CHILONZOR'), 'groceries']]) })
      );
      expect(review.skip).toEqual([{ operation: copy, reason: 'bank_statement_copy' }]);
      expect(review.new.map(item => item.operation.externalId)).toEqual([bank.externalId, uzcard.externalId]);
    });

    it('the same operation sent twice', () => {
      const once = op();
      const review = reviewStatement({ operations: [once, { ...once }], cards: CARDS }, data({ records: [record('r1')] }));
      expect(review.already).toHaveLength(1);
      expect(review.skip).toEqual([{ operation: once, reason: 'duplicate' }]);
    });
  });

  it('sums every group for the headings of the screen', () => {
    const operations = [
      op({ occurredAt: '2026-11-18T09:00:00+05:00' }),
      op({ merchant: 'OOO ALFA TRADE', amountMinor: 4000000, occurredAt: '2026-11-28T09:00:00+05:00' }),
      op({ kind: 'cashback', direction: 'credit', merchant: '', amountMinor: 1000000, occurredAt: '2026-12-02T09:00:00+05:00' }),
      op({ kind: 'cash_withdrawal', amountMinor: 20000000 }),
      op({ status: 'pending', amountMinor: 700000 }),
    ];
    const review = reviewStatement(
      { operations, cards: CARDS },
      data({ records: [record('r1', { date: '2026-11-18', createdAt: at('2026-11-18T09:01:00+05:00'), source: 'telegram' })] })
    );
    expect(review.summary).toEqual({
      operations: 5,
      from: '2026-11-18',
      to: '2026-12-02',
      already: { count: 1, rows: 1, debitMinor: 18640000, creditMinor: 0, sources: ['telegram'] },
      new: { count: 1, debitMinor: 0, creditMinor: 1000000 },
      transfer: { count: 1, debitMinor: 20000000, creditMinor: 0 },
      ask: { count: 1, debitMinor: 4000000, creditMinor: 0 },
      skip: { count: 1, debitMinor: 700000, creditMinor: 0 },
    });
  });

  it('reviews the largest statement it takes against years of records without comparing each row with each record', () => {
    const operations = Array.from({ length: 5000 }, (_, n) => op({ amountMinor: 100000 + (n % 300) * 100 }));
    const records = Array.from({ length: 10000 }, (_, n) => record(`r${n}`, { amountMinor: 100000 + (n % 300) * 100 }));
    const started = Date.now();
    const review = reviewStatement({ operations, cards: CARDS }, data({ records }));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(review.summary.operations).toBe(5000);
  });
});
