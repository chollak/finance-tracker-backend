import { Account } from '../src/modules/account/domain/account';
import { Category } from '../src/modules/category/domain/category';
import { parseReceiptText } from '../src/modules/statementImport/domain/receipts/parseReceipt';
import { reviewStatement, ReviewData } from '../src/modules/statementImport/domain/reviewStatement';
import { isStatementExternalId, statementClientId } from '../src/modules/statementImport/domain/statementCommit';
import { isClientId } from '../src/modules/transaction/domain/clientId';
import { RECEIPTS } from './fixtures/receipts';

/**
 * #650: Uzum Bank's transfer receipt, a PDF with English labels. Made-up receipts in the layout of the real one: the
 * time — «Transaction date», local; the debit — «Sender amount», the credit — «Receiver amount», «Sender fee» above 0 —
 * a fee of its own; the id — «Transaction ID» in lower case. Its file name ends with «_uzum.pdf», as the payment's does.
 */

const FILE_NAME = '860012******1111_02.12.2026_18.40.05_uzum.pdf';

function parsed(text: string, fileName = FILE_NAME) {
  const result = parseReceiptText(text, fileName);
  if ('reason' in result) throw new Error(`refused: ${result.reason}`);
  return result;
}

const ID = 'receipt:uzum:0a1b2c3d4e5f60718293a4b5c6d7e8f9';
const COMMON = {
  source: 'receipt', occurredAt: '2026-12-02T18:40:05+05:00', currency: 'UZS', pending: false, status: 'completed', statusLabel: '',
};
const TRANSFER = [
  { ...COMMON, externalId: ID, cardLast4: '1111', amountMinor: 12500050, direction: 'debit', kind: 'card_transfer', merchant: 'PETROV PETR' },
  { ...COMMON, externalId: `${ID}:to`, cardLast4: '3333', amountMinor: 12500050, direction: 'credit', kind: 'card_transfer', merchant: 'IVANOV IVAN' },
];

describe('Uzum Bank transfer receipt (#650)', () => {
  it.each([
    ['label\\tvalue rows, as the phone makes them', RECEIPTS.uzumTransfer],
    ['columns: every label, then every value', RECEIPTS.uzumTransferColumns],
  ])('reads the transfer from %s: the debit of the sender and the credit of the recipient', (_layout, text) => {
    const receipt = parsed(text);
    expect(receipt.bank).toBe('uzum');
    expect(receipt.operations).toEqual(TRANSFER);
  });

  it('is read by its own labels, with any file name or none', () => {
    expect(parsed(RECEIPTS.uzumTransfer, '').operations).toEqual(TRANSFER);
    expect(parsed(RECEIPTS.uzumTransfer, 'receipt.pdf').operations).toEqual(TRANSFER);
  });

  it('a transfer between cards of one holder is a move: own_transfer, both sides, the name in any order', () => {
    const own = RECEIPTS.uzumTransfer.replace('PETROV PETR', 'IVAN IVANOV');
    expect(parsed(own).operations.map(op => [op.direction, op.kind, op.cardLast4])).toEqual([
      ['debit', 'own_transfer', '1111'],
      ['credit', 'own_transfer', '3333'],
    ]);
  });

  it('takes the time of the transaction, not of the credit', () => {
    const later = RECEIPTS.uzumTransfer.replace('Received date\t02.12.2026 18:40:07', 'Received date\t03.12.2026 09:00:00');
    expect(parsed(later).operations[0].occurredAt).toBe('2026-12-02T18:40:05+05:00');
  });

  it('the credit is «Receiver amount», the debit «Sender amount»; a sender fee above 0 is a fee of its own', () => {
    const withFee = RECEIPTS.uzumTransfer
      .replace('Receiver amount\t125,000.50 UZS', 'Receiver amount\t124,000.00 UZS')
      .replace('Sender fee\t0.00 UZS', 'Sender fee\t1,250.00 UZS');
    expect(parsed(withFee).operations.map(op => [op.externalId, op.direction, op.kind, op.amountMinor, op.merchant])).toEqual([
      [ID, 'debit', 'card_transfer', 12500050, 'PETROV PETR'],
      [`${ID}:to`, 'credit', 'card_transfer', 12400000, 'IVANOV IVAN'],
      [`${ID}:fee`, 'debit', 'purchase', 125000, 'Комиссия Uzum'],
    ]);
  });

  it('«Sender amount» with the fee already in it: the fee is not counted twice (#647)', () => {
    // 125 000 left the card: 124 000 reached the recipient and 1 000 is the fee
    const included = RECEIPTS.uzumTransfer
      .replace('Receiver amount\t125,000.50 UZS', 'Receiver amount\t124,000.00 UZS')
      .replace('Sender fee\t0.00 UZS', 'Sender fee\t1,000.00 UZS')
      .replace('Sender amount\t125,000.50 UZS', 'Sender amount\t125,000.00 UZS');
    const operations = parsed(included).operations;
    expect(operations.map(op => [op.direction, op.kind, op.amountMinor])).toEqual([
      ['debit', 'card_transfer', 12400000],
      ['credit', 'card_transfer', 12400000],
      ['debit', 'purchase', 100000],
    ]);
    // What left the card is «Sender amount», whole
    expect(operations.filter(op => op.direction === 'debit').reduce((sum, op) => sum + op.amountMinor, 0)).toBe(12500000);
  });

  it('refuses a sender fee in another currency (#647)', () => {
    expect(parseReceiptText(RECEIPTS.uzumTransfer.replace('Sender fee\t0.00 UZS', 'Sender fee\t1.00 USD'), FILE_NAME)).toEqual({ reason: 'incomplete' });
  });

  it('read as columns, a label without its value trusts none of the values after it (#647)', () => {
    // «Received date» lost its value: every value after it would go to the label before
    const lost = RECEIPTS.uzumTransferColumns.replace('02.12.2026 18:40:07\n', '');
    expect(parseReceiptText(lost, FILE_NAME)).toEqual({ reason: 'incomplete' });
  });

  it.each([
    ['sender amount', 'Sender amount\t125,000.50 UZS', 'Sender amount\t10.00 USD'],
    ['receiver amount', 'Receiver amount\t125,000.50 UZS', 'Receiver amount\t10.00 USD'],
  ])('refuses a %s in another currency: an operation is written in сум', (_field, from, to) => {
    expect(parseReceiptText(RECEIPTS.uzumTransfer.replace(from, to), FILE_NAME)).toEqual({ reason: 'incomplete' });
  });

  it.each([
    ['time', /^Transaction date.*$/m],
    ['amount', /^Sender amount.*$/m],
    ["sender's card", /^Sender\t.*$/m],
  ])('is incomplete without its %s, not read as a payment of Uzum', (_field, line) => {
    expect(parseReceiptText(RECEIPTS.uzumTransfer.replace(line, ''), FILE_NAME)).toEqual({ reason: 'incomplete' });
  });

  it('leaves the receipts of the other banks to their rules, the Uzum payment too', () => {
    expect(parsed(RECEIPTS.uzumPayment, '446613******0455_03.12.2026_09.15.04_uzum.pdf').bank).toBe('uzum');
    expect(parsed(RECEIPTS.uzumPayment, '446613******0455_03.12.2026_09.15.04_uzum.pdf').operations[0].kind).toBe('purchase');
    expect(parsed(RECEIPTS.paymeTransfer, '').bank).toBe('payme');
    expect(parsed(RECEIPTS.alifTransfer, '').bank).toBe('alif');
    expect(parsed(RECEIPTS.tbcOwnTransfer, '').bank).toBe('tbc');
  });

  it('gives ids the commit takes, the same for both layouts', () => {
    const ids = parsed(RECEIPTS.uzumTransfer).operations.map(op => op.externalId);
    expect(parsed(RECEIPTS.uzumTransferColumns).operations.map(op => op.externalId)).toEqual(ids);
    for (const id of ids) {
      expect(isStatementExternalId(id)).toBe(true);
      expect(isClientId(statementClientId(`${id}:fee`))).toBe(true);
    }
  });

  describe('in the review (#625)', () => {
    const USER = 'user-1';
    const account = (id: string, name: string): Account => ({
      id, userId: USER, name, kind: 'card', currency: 'UZS', openingBalanceMinor: 0, openingDate: '2026-01-01', openingAt: null,
      isHidden: false, sortOrder: 0,
    });
    const CATEGORIES: Category[] = [
      { id: 'c-other', userId: USER, type: 'expense', name: 'Другое', color: 'mist', isHidden: false, isOther: true, sortOrder: 0, presetKey: 'other' },
    ];
    const DATA: ReviewData = {
      accounts: [account('a-uzum', 'Uzum'), account('a-tbc', 'TBC')], records: [], moves: [], categories: CATEGORIES,
      learnedMerchants: new Map(), links: new Map(),
    };

    it('both cards the user\'s: one move', () => {
      const cards = [{ cardLast4: '1111', accountId: 'a-uzum' }, { cardLast4: '3333', accountId: 'a-tbc' }];
      const review = reviewStatement({ operations: parsed(RECEIPTS.uzumTransfer).operations, cards }, DATA);
      expect(review.transfer).toEqual([expect.objectContaining({ fromAccountId: 'a-uzum', toAccountId: 'a-tbc', amountMinor: 12500050 })]);
      expect(review.ask).toEqual([]);
    });

    it('own cards with a receiver fee above 0 still make one move (#647)', () => {
      const own = RECEIPTS.uzumTransfer
        .replace('PETROV PETR', 'IVAN IVANOV')
        .replace('Receiver fee\t0.00 UZS', 'Receiver fee\t500.00 UZS')
        .replace('Receiver amount\t125,000.50 UZS', 'Receiver amount\t124,500.50 UZS');
      const cards = [{ cardLast4: '1111', accountId: 'a-uzum' }, { cardLast4: '3333', accountId: 'a-tbc' }];
      const review = reviewStatement({ operations: parsed(own).operations, cards }, DATA);
      // What reached the card moves; the receiver's fee is a purchase of its own
      expect(review.transfer).toEqual([expect.objectContaining({ fromAccountId: 'a-uzum', toAccountId: 'a-tbc', amountMinor: 12450050 })]);
      const others = [...review.new, ...review.ask].map(item => [item.operation.merchant, item.operation.amountMinor]);
      expect(others).toEqual([['Комиссия Uzum', 50000]]);
    });

    it("the recipient's card another's: the phone sends the debit alone — «Трата или перемещение?»", () => {
      const [debit] = parsed(RECEIPTS.uzumTransfer).operations;
      const review = reviewStatement({ operations: [debit], cards: [{ cardLast4: '1111', accountId: 'a-uzum' }] }, DATA);
      expect(review.ask).toEqual([expect.objectContaining({ reason: 'card_transfer' })]);
    });
  });
});
