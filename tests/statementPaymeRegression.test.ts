import fs from 'fs';
import path from 'path';
import { Account } from '../src/modules/account/domain/account';
import { AccountMove } from '../src/modules/account/domain/accountMove';
import { Category } from '../src/modules/category/domain/category';
import { Transaction } from '../src/modules/transaction/domain/transactionEntity';
import { parseStatementWorkbook } from '../src/modules/statementImport/domain/parseStatementWorkbook';
import { reviewStatement } from '../src/modules/statementImport/domain/reviewStatement';
import { StatementOperation } from '../src/modules/statementImport/domain/statementOperation';
import { StatementReview } from '../src/modules/statementImport/domain/statementReview';
import { ImportedTarget } from '../src/modules/statementImport/domain/statementLedger';
import { XlsxWorkbookReader } from '../src/modules/statementImport/infrastructure/xlsxWorkbookReader';

/**
 * #972: a Payme export of three cards, every case a real statement of December 2026 got wrong, run through the parser
 * and the review as the app runs them. The file is made up (`tests/fixtures/statements/make-fixtures.py`,
 * `payme-three-cards.xlsx`): the shape of each row is the real one, no value is.
 *
 * Each row's group is checked, so a change to the parser or the matching that moves any row shows here first.
 */

const USER = 'user-1';
const reader = new XlsxWorkbookReader();
const file = fs.readFileSync(path.join(__dirname, 'fixtures', 'statements', 'payme-three-cards.xlsx'));

function operationsOf(): StatementOperation[] {
  const parsed = parseStatementWorkbook(reader.read(file));
  if (!('operations' in parsed)) throw new Error(`not parsed: ${parsed.reason}`);
  expect(parsed.warnings).toEqual([]);
  return parsed.operations;
}

const account = (id: string, name: string, extra: Partial<Account> = {}): Account => ({
  id, userId: USER, name, kind: 'card', currency: 'UZS', openingBalanceMinor: 0, openingDate: '2026-10-01', openingAt: null,
  isHidden: false, sortOrder: 0, ...extra,
});

const ACCOUNTS: Account[] = [
  account('a-savings', 'Копилка', { kind: 'cash' }),
  account('a-visa', 'Карта Visa'),
  account('a-salary', 'ЗП'),
  account('a-cash', 'Наличные', { kind: 'cash' }),
  account('a-deposit', 'Вклад банка'),
];

const CARDS = [
  { cardLast4: '7101', accountId: 'a-savings' },
  { cardLast4: '7103', accountId: 'a-visa' },
  { cardLast4: '7102', accountId: 'a-salary' },
];

const CATEGORIES: Category[] = [
  { id: 'c-cafe', userId: USER, type: 'expense', name: 'Кафе', color: 'rose', isHidden: false, isOther: false, sortOrder: 0, presetKey: 'cafe' },
  { id: 'c-other', userId: USER, type: 'expense', name: 'Другое', color: 'mist', isHidden: false, isOther: true, sortOrder: 1, presetKey: 'other' },
];

const local = (iso: string) => new Date(`${iso}+05:00`).toISOString();

/** An Apple Pay payment of the Visa card, written at the moment it was paid. */
const applePay = (id: string, amountMinor: number, paidAt: string, merchant: string): Transaction => ({
  id, userId: USER, accountId: 'a-visa', amount: amountMinor / 100, amountMinor, currency: 'UZS', type: 'expense',
  date: paidAt.slice(0, 10), createdAt: local(paidAt), source: 'apple_pay', merchant, category: 'Кафе', categoryId: 'c-cafe',
  description: merchant,
});

const RECORDS: Transaction[] = [
  applePay('r-cafe', 5800000, '2026-12-14T14:20:30', 'Ooo Demo Cafe'),
  // The rides of the 11th and of the 13th; the posting at 00:27 of the 13th is the 11th's
  applePay('r-ride-11', 250000, '2026-12-11T09:00:00', 'Проезд'),
  applePay('r-ride-13', 250000, '2026-12-13T11:09:00', 'Проезд'),
  // Saturday's purchase, posted on Wednesday
  applePay('r-retail', 2030000, '2026-12-05T16:37:00', 'Demo Retail'),
];

/** Visa → savings, written once as a move when the savings card's row was answered «Перемещение». */
const HALF_MOVE: AccountMove = {
  id: 'm-half', userId: USER, kind: 'transfer', fromAccountId: 'a-visa', toAccountId: 'a-savings', fromAmountMinor: 40000000,
  toAmountMinor: 40000000, dealRateMinor: null, cbuRateMinor: null, date: '2026-12-09', note: null,
  createdAt: new Date(local('2026-12-09T12:23:43')), deletedAt: null,
};

/** The payment abroad, written in сум from the bank's own statement the day before Payme's posting. */
const HOSTING_IN_SUM: Transaction = {
  ...applePay('r-hosting', 191912700, '2026-12-07T11:10:56', 'demohosting'), source: 'statement', description: 'сервер',
};

function review(records: Transaction[] = RECORDS): { operations: StatementOperation[]; result: StatementReview } {
  const operations = operationsOf();
  const savingsHalf = operations.find(op => op.cardLast4 === '7101' && op.amountMinor === 40000000)!;
  const links = new Map<string, ImportedTarget>([[savingsHalf.externalId, { kind: 'move', targetId: 'm-half' }]]);
  const result = reviewStatement(
    { operations, cards: CARDS },
    { accounts: ACCOUNTS, records, moves: [HALF_MOVE], categories: CATEGORIES, learnedMerchants: new Map(), links },
  );
  return { operations, result };
}

/** Each row as «card amount merchant → group», in the order of the file. */
function groupsOf({ operations, result }: ReturnType<typeof review>): string[] {
  const groupOf = (operation: StatementOperation): string => {
    const already = result.already.find(item => item.operation === operation);
    if (already) return `already ${already.match.kind} ${already.match.id}`;
    const move = result.transfer.find(item => item.operations.includes(operation));
    if (move) return `move ${move.fromAccountId} → ${move.toAccountId} (${move.reason})`;
    const ask = result.ask.find(item => item.operation === operation);
    if (ask) return `ask ${ask.reason}`;
    const skip = result.skip.find(item => item.operation === operation);
    if (skip) return `skip ${skip.reason}`;
    return result.new.some(item => item.operation === operation) ? 'new' : 'nowhere';
  };
  const sign = (operation: StatementOperation) => (operation.direction === 'debit' ? '-' : '+');
  return operations.map(op => `${op.cardLast4} ${sign(op)}${op.amountMinor / 100} ${op.merchant} → ${groupOf(op)}`);
}

describe('a Payme export of three cards, as the app reviews it (#972)', () => {
  it('reads every row: the kinds Payme names, in sum, by the card', () => {
    const kinds = operationsOf().map(op => `${op.cardLast4} ${op.direction} ${op.amountMinor} ${op.kind}`);
    expect(kinds).toEqual([
      '7102 debit 150000000 deposit_transfer',
      '7103 debit 5800000 purchase',
      '7102 debit 70000000 card_transfer',
      '7103 credit 70000000 card_transfer',
      '7101 credit 3000000 card_transfer',
      '7103 debit 3000000 card_transfer',
      '7101 debit 800000 card_transfer',
      '7103 debit 5432100 purchase',
      '7103 debit 250000 purchase',
      '7101 credit 40000000 card_transfer',
      '7103 debit 40000000 card_transfer',
      '7103 debit 2030000 purchase',
      '7103 debit 15576 purchase',
      '7101 debit 80361702 purchase',
      '7103 credit 200000 card_transfer',
      '7101 debit 200000 card_transfer',
      '7102 debit 123456707 card_transfer',
      '7103 credit 123456706 card_transfer',
    ]);
  });

  it('puts every row where it belongs', () => {
    expect(groupsOf(review())).toEqual([
      // A payment into the deposit is a move to the deposit account
      '7102 -1500000 DEMO DEPOSITS → move a-salary → a-deposit (deposit)',
      '7103 -58000 OOO DEMO CAFE → already record r-cafe',
      '7102 -700000 Перевод с карты → move a-salary → a-visa (pair)',
      '7103 +700000 JSCB DEMO Bank → move a-salary → a-visa (pair)',
      '7101 +30000 Перевод на карту → move a-visa → a-savings (pair)',
      '7103 -30000 JSCB DEMO Bank → move a-visa → a-savings (pair)',
      '7101 -8000 Перевод с карты → ask card_transfer',
      '7103 -54321 Внешний поставщик → ask no_category',
      // The night's posting is the ride of the 11th, never the ride of the 13th written ten hours after it
      '7103 -2500 OOO DEMO TRANSIT → already record r-ride-11',
      // A move written for one row of the pair closes the other one too
      '7101 +400000 Перевод на карту → already move m-half',
      '7103 -400000 JSCB DEMO Bank → already move m-half',
      // Four days after a Saturday purchase
      '7103 -20300 DEMO RETAIL → already record r-retail',
      // Dollars, not сум: left out rather than written as 155,76 сум (found by its shop when written in сум, below)
      '7103 -155.76 demohosting → skip foreign_amount',
      // A bill with тийины is in сум all the same
      '7101 -803617.02 DEMO MUNIS → ask no_category',
      '7103 +2000 Demo D. → move a-savings → a-visa (pair)',
      '7101 -2000 Demo D. → move a-savings → a-visa (pair)',
      // The two banks a тийин apart; the move is what left the card
      '7102 -1234567.07 Перевод с карты → move a-salary → a-visa (pair)',
      '7103 +1234567.06 JSCB DEMO Bank → move a-salary → a-visa (pair)',
    ]);
  });

  it('finds the payment abroad by its shop when it is written in сум: already, not left out', () => {
    const rows = groupsOf(review([...RECORDS, HOSTING_IN_SUM]));
    expect(rows.filter(row => row.includes('demohosting'))).toEqual(['7103 -155.76 demohosting → already record r-hosting']);
    // Another shop's record of that amount day is not it
    const other = { ...HOSTING_IN_SUM, id: 'r-other', merchant: 'Demo Market' };
    expect(groupsOf(review([...RECORDS, other])).filter(row => row.includes('demohosting')))
      .toEqual(['7103 -155.76 demohosting → skip foreign_amount']);
  });

  it('asks where a deposit payment went when the deposit account is hidden: a move to it would not be written', () => {
    const operations = operationsOf();
    const accounts = ACCOUNTS.map(item => (item.id === 'a-deposit' ? { ...item, isHidden: true } : item));
    const result = reviewStatement(
      { operations, cards: CARDS },
      { accounts, records: RECORDS, moves: [], categories: CATEGORIES, learnedMerchants: new Map(), links: new Map() },
    );
    const deposit = operations.find(op => op.kind === 'deposit_transfer')!;
    expect(result.ask.find(item => item.operation === deposit)?.reason).toBe('no_counterpart');
    expect(result.transfer.some(item => item.toAccountId === 'a-deposit' || item.fromAccountId === 'a-deposit')).toBe(false);
  });

  it('leaves the ride of the 13th free for its own posting a night or two later', () => {
    const { result } = review();
    const taken = new Set(result.already.map(item => item.match.id));
    expect(taken.has('r-ride-13')).toBe(false);
  });

  it('counts each move once in the summary', () => {
    const { result } = review();
    expect(result.summary.transfer.count).toBe(5);
    expect(result.summary.already.count).toBe(4);
    expect(result.summary.skip.count).toBe(1);
  });
});
