import { Account } from '../src/modules/account/domain/account';
import { Category } from '../src/modules/category/domain/category';
import { Transaction } from '../src/modules/transaction/domain/transactionEntity';
import { reviewStatement, ReviewData } from '../src/modules/statementImport/domain/reviewStatement';
import { parseReceiptText } from '../src/modules/statementImport/domain/receipts/parseReceipt';
import { StatementOperation } from '../src/modules/statementImport/domain/statementOperation';
import { RECEIPTS } from './fixtures/receipts';

/**
 * #629: a receipt goes through the review of a statement (#625) as it is — one path of matching and writing. Both
 * cards the user's own — a move; the recipient a stranger's card (the phone leaves its credit out) — the question
 * «Трата или перемещение?»; a payment Apple Pay already wrote — already there.
 */

const USER = 'user-1';
const account = (id: string, name: string): Account => ({
  id, userId: USER, name, kind: 'card', currency: 'UZS', openingBalanceMinor: 0, openingDate: '2026-01-01', openingAt: null,
  isHidden: false, sortOrder: 0,
});
const ACCOUNTS = [account('a-tbc', 'Карта TBC'), account('a-humo', 'Humo'), account('a-uzum', 'Uzum')];
const CATEGORIES: Category[] = [
  { id: 'c-other', userId: USER, type: 'expense', name: 'Другое', color: 'mist', isHidden: false, isOther: true, sortOrder: 0, presetKey: 'other' },
];

const data = (extra: Partial<ReviewData> = {}): ReviewData => ({
  accounts: ACCOUNTS, records: [], moves: [], categories: CATEGORIES, learnedMerchants: new Map(), links: new Map(), ...extra,
});

function operationsOf(text: string, fileName?: string): StatementOperation[] {
  const parsed = parseReceiptText(text, fileName);
  if ('reason' in parsed) throw new Error(parsed.reason);
  return parsed.operations;
}

describe('a receipt in the review of a statement (#629)', () => {
  it('a transfer between two own cards is one move', () => {
    const review = reviewStatement({
      operations: operationsOf(RECEIPTS.paymeTransfer),
      cards: [{ cardLast4: '1111', accountId: 'a-tbc' }, { cardLast4: '2222', accountId: 'a-humo' }],
    }, data());
    expect(review.transfer).toEqual([expect.objectContaining({
      fromAccountId: 'a-tbc', toAccountId: 'a-humo', amountMinor: 200000, reason: 'pair',
    })]);
    expect([...review.ask, ...review.new, ...review.skip]).toEqual([]);
  });

  it("a transfer to a stranger's card asks «Трата или перемещение?»", () => {
    const [debit] = operationsOf(RECEIPTS.alifTransfer);
    const review = reviewStatement({ operations: [debit], cards: [{ cardLast4: '1111', accountId: 'a-tbc' }] }, data());
    expect(review.ask).toEqual([expect.objectContaining({ accountId: 'a-tbc', reason: 'card_transfer' })]);
  });

  it('a payment Apple Pay already wrote is already there: sharing the receipt writes nothing twice', () => {
    const [payment] = operationsOf(RECEIPTS.uzumPayment);
    const applePay: Transaction = {
      id: 'r1', userId: USER, accountId: 'a-uzum', amount: 2500, amountMinor: 250000, currency: 'UZS', type: 'expense',
      date: '2026-12-03', createdAt: new Date('2026-12-03T09:15:20+05:00').toISOString(), source: 'apple_pay',
      merchant: 'DEMO SERVICE', category: 'Другое', categoryId: 'c-other', description: 'DEMO SERVICE',
    };
    const review = reviewStatement({ operations: [payment], cards: [{ cardLast4: '0455', accountId: 'a-uzum' }] }, data({ records: [applePay] }));
    expect(review.already).toEqual([expect.objectContaining({ match: { kind: 'record', id: 'r1', source: 'apple_pay', by: 'time' } })]);
  });

  // #910: a statement loaded an hour before the transfer wrote a record of the same amount that day — another payment
  const statementRecord = (date: string, createdAt: string, source: Transaction['source'] = 'statement'): Transaction => ({
    id: 'r-earlier', userId: USER, accountId: 'a-tbc', amount: 8000, amountMinor: 800000, currency: 'UZS', type: 'expense',
    date, createdAt: new Date(createdAt).toISOString(), source,
    merchant: '', category: 'Другое', categoryId: 'c-other', description: '',
  });
  const reviewTransfer = (record: Transaction) => {
    const [debit] = operationsOf(RECEIPTS.alifTransfer);
    return reviewStatement({ operations: [debit], cards: [{ cardLast4: '1111', accountId: 'a-tbc' }] }, data({ records: [record] }));
  };

  it('a record of a statement loaded before the receipt\'s moment is another payment (#910)', () => {
    const review = reviewTransfer(statementRecord('2026-12-05', '2026-12-05T17:40:00+05:00'));
    expect(review.already).toEqual([]);
    expect(review.ask).toEqual([expect.objectContaining({ accountId: 'a-tbc', reason: 'card_transfer' })]);
  });

  it('a receipt is never the purchase of an earlier day the bank posted later (#910, #645 is of statements)', () => {
    expect(reviewTransfer(statementRecord('2026-12-04', '2026-12-04T12:00:00+05:00')).already).toEqual([]);
    expect(reviewTransfer(statementRecord('2026-12-04', '2026-12-06T12:00:00+05:00')).already).toEqual([]);
  });

  it('a record of a statement loaded after the receipt\'s moment is still the same transfer (#910)', () => {
    const review = reviewTransfer(statementRecord('2026-12-05', '2026-12-05T21:00:00+05:00'));
    expect(review.already).toEqual([expect.objectContaining({ match: expect.objectContaining({ id: 'r-earlier', source: 'statement' }) })]);
  });

  it('a record the user typed before the transfer of that day is still found by its day (#910)', () => {
    const review = reviewTransfer(statementRecord('2026-12-05', '2026-12-05T17:40:00+05:00', 'telegram'));
    expect(review.already).toEqual([expect.objectContaining({ match: expect.objectContaining({ id: 'r-earlier', by: 'day' }) })]);
  });

  it('the same receipt committed before is already there by its id', () => {
    const [payment] = operationsOf(RECEIPTS.uzumPayment);
    const review = reviewStatement(
      { operations: [payment], cards: [{ cardLast4: '0455', accountId: 'a-uzum' }] },
      data({ links: new Map([[payment.externalId, { kind: 'record', targetId: 'r9' }]]) }),
    );
    expect(review.already).toEqual([expect.objectContaining({ match: expect.objectContaining({ id: 'r9', by: 'external_id' }) })]);
  });
});
