import { Account } from '../src/modules/account/domain/account';
import { AccountMove } from '../src/modules/account/domain/accountMove';
import { Category } from '../src/modules/category/domain/category';
import { Transaction } from '../src/modules/transaction/domain/transactionEntity';
import { parseReceiptText } from '../src/modules/statementImport/domain/receipts/parseReceipt';
import { reviewStatement, ReviewData } from '../src/modules/statementImport/domain/reviewStatement';
import { isStatementExternalId, statementClientId } from '../src/modules/statementImport/domain/statementCommit';
import { StatementOperation } from '../src/modules/statementImport/domain/statementOperation';
import { isClientId } from '../src/modules/transaction/domain/clientId';
import { RECEIPTS } from './fixtures/receipts';

/**
 * #648: TBC's receipt, a PDF with a text layer, as the phone makes it rows. Made-up receipts in the layout of the real
 * one: the amount — «Фактическая сумма»; the time — «Дата/Время транзакции», local; «Создание платежного поручения» is
 * when the receipt was made and is not read; «Перевод между своими картами» — a debit and a credit of own cards.
 */

function parsed(text: string, fileName?: string) {
  const result = parseReceiptText(text, fileName);
  if ('reason' in result) throw new Error(`refused: ${result.reason}`);
  return result;
}

const OWN_TRANSFER = [
  {
    source: 'receipt', externalId: 'receipt:tbc:tbc1234567890uz', cardLast4: '1111', occurredAt: '2026-12-01T10:15:30+05:00',
    amountMinor: 150000, currency: 'UZS', direction: 'debit', kind: 'own_transfer', merchant: 'IVANOV I.',
    pending: false, status: 'completed', statusLabel: 'Завершено',
  },
  {
    source: 'receipt', externalId: 'receipt:tbc:tbc1234567890uz:to', cardLast4: '2222', occurredAt: '2026-12-01T10:15:30+05:00',
    amountMinor: 150000, currency: 'UZS', direction: 'credit', kind: 'own_transfer', merchant: 'IVANOV I.',
    pending: false, status: 'completed', statusLabel: 'Завершено',
  },
];

/** A TBC receipt of another type: the recipient's block replaced. */
const withType = (type: string, recipient: string[]) => RECEIPTS.tbcOwnTransferLines
  .replace('Перевод между своими картами', type)
  .replace(/Получатель\n[\s\S]*?(?=Создание)/, `Получатель\n${recipient.join('\n')}\n`);

describe('TBC receipt (#648)', () => {
  it.each([
    ['blocks side by side, as the phone makes rows of the PDF', RECEIPTS.tbcOwnTransfer],
    ['every piece on its own line', RECEIPTS.tbcOwnTransferLines],
  ])('«Перевод между своими картами» with %s: the debit of the sender and the credit of the recipient', (_layout, text) => {
    const receipt = parsed(text);
    expect(receipt.bank).toBe('tbc');
    expect(receipt.operations).toEqual(OWN_TRANSFER);
  });

  it('takes the time of the transaction, not of the payment order', () => {
    const swapped = RECEIPTS.tbcOwnTransfer.replace('2026-12-01 10:16:02', '2026-12-02 09:00:00');
    expect(parsed(swapped).operations[0].occurredAt).toBe('2026-12-01T10:15:30+05:00');
  });

  it('takes «Фактическая сумма», not «Сумма транзакции»', () => {
    const converted = RECEIPTS.tbcOwnTransfer.replace('Сумма транзакции 1500.00 UZS', 'Сумма транзакции 10.00 USD');
    expect(parsed(converted).operations.map(op => op.amountMinor)).toEqual([150000, 150000]);
  });

  it('refuses an actual amount in another currency: an operation is written in сум', () => {
    const dollars = RECEIPTS.tbcOwnTransfer.replace('Фактическая сумма 1500.00 UZS', 'Фактическая сумма 15.00 USD');
    expect(parseReceiptText(dollars)).toEqual({ reason: 'incomplete' });
  });

  it.each([
    ['time', (text: string) => text.replace(/Дата\/Время транзакции:\n.*$/, '')],
    ['amount', (text: string) => text.replace(/^Фактическая сумма.*$/m, '')],
    ["sender's card", (text: string) => text.replace(/^Карта 860012\*+1111$/m, 'Карта')],
  ])('is incomplete without its %s', (_field, cut) => {
    expect(parseReceiptText(cut(RECEIPTS.tbcOwnTransferLines))).toEqual({ reason: 'incomplete' });
  });

  it('marks «Ожидается» as pending and a declined one as not completed', () => {
    expect(parsed(RECEIPTS.tbcOwnTransfer.replace('Статус Завершено', 'Статус Ожидается')).operations[0]).toMatchObject({ status: 'pending', pending: true });
    expect(parsed(RECEIPTS.tbcOwnTransfer.replace('Статус Завершено', 'Статус Отклонено')).operations[0]).toMatchObject({ status: 'other' });
  });

  it("a transfer to another's card asks «Трата или перемещение?»: card_transfer", () => {
    const receipt = parsed(withType('Перевод с номером карты', ['Имя PETROV P.', 'Карта 986010******3333', 'Счёт', 'Банк Saderat Bank']));
    expect(receipt.operations.map(op => [op.direction, op.kind, op.cardLast4, op.merchant])).toEqual([
      ['debit', 'card_transfer', '1111', 'PETROV P.'],
      ['credit', 'card_transfer', '3333', 'IVANOV I.'],
    ]);
  });

  it('a payment with no card of the recipient is a purchase at the recipient', () => {
    const receipt = parsed(withType('Онлайн-транзакция', ['Имя DEMO SHOP', 'Счёт', 'Банк TBC Bank']));
    expect(receipt.operations).toEqual([expect.objectContaining({
      direction: 'debit', kind: 'purchase', cardLast4: '1111', merchant: 'DEMO SHOP', amountMinor: 150000,
    })]);
  });

  it('a field alone on its row does not take the next label\'s row: «Имя» empty above «Карта» (#647)', () => {
    const noName = RECEIPTS.tbcOwnTransferLines.replace(/(Получатель\n)Имя IVANOV I\./, '$1Имя');
    const [debit, credit] = parsed(noName).operations;
    expect(debit.merchant).toBe('');
    expect(credit.cardLast4).toBe('2222');
  });

  it('is TBC by «Фактическая сумма» and «Детали транзакции» without its number: the id is made of the fields (#647)', () => {
    const receipt = parsed(RECEIPTS.tbcOwnTransfer.replace('№ TBC1234567890UZ\n', ''));
    expect(receipt.bank).toBe('tbc');
    expect(receipt.operations[0].externalId).toMatch(/^receipt:tbc:[0-9a-f]{20}$/);
    expect(parsed(RECEIPTS.tbcOwnTransferLines.replace('№ TBC1234567890UZ\n', '')).operations[0].externalId).toBe(receipt.operations[0].externalId);
  });

  it('a move between own cards without the recipient\'s card names the recipient on the debit (#647)', () => {
    const receipt = parsed(withType('Перевод между своими картами', ['Имя IVANOV I.', 'Счёт', 'Банк Saderat Bank']));
    expect(receipt.operations).toEqual([expect.objectContaining({
      direction: 'debit', kind: 'own_transfer', cardLast4: '1111', merchant: 'IVANOV I.',
    })]);
  });

  it('is TBC though the text names other banks', () => {
    for (const bank of ['Saderat Bank', 'Uzum Bank', 'Alif Bank', 'Payme']) {
      expect(parsed(RECEIPTS.tbcOwnTransfer.replace('Saderat Bank', bank)).bank).toBe('tbc');
    }
  });

  it('leaves the receipts of the other banks to their rules', () => {
    expect(parsed(RECEIPTS.paymeTransfer).bank).toBe('payme');
    expect(parsed(RECEIPTS.uzumPayment).bank).toBe('uzum');
    expect(parsed(RECEIPTS.alifTransfer).bank).toBe('alif');
    expect(parsed(RECEIPTS.alifTransferPhoto).bank).toBe('alif');
  });

  it('gives ids the commit takes, the same for both layouts and for the number in any case', () => {
    const ids = parsed(RECEIPTS.tbcOwnTransfer).operations.map(op => op.externalId);
    expect(parsed(RECEIPTS.tbcOwnTransferLines).operations.map(op => op.externalId)).toEqual(ids);
    expect(parsed(RECEIPTS.tbcOwnTransfer.replace('TBC1234567890UZ', 'tbc1234567890uz')).operations[0].externalId).toBe(ids[0]);
    for (const id of ids) {
      expect(isStatementExternalId(id)).toBe(true);
      expect(isClientId(statementClientId(`${id}:fee`))).toBe(true);
    }
  });

  describe('in the review, after the statement brought the same operation (#625)', () => {
    const USER = 'user-1';
    const account = (id: string, name: string): Account => ({
      id, userId: USER, name, kind: 'card', currency: 'UZS', openingBalanceMinor: 0, openingDate: '2026-01-01', openingAt: null,
      isHidden: false, sortOrder: 0,
    });
    const CATEGORIES: Category[] = [
      { id: 'c-other', userId: USER, type: 'expense', name: 'Другое', color: 'mist', isHidden: false, isOther: true, sortOrder: 0, presetKey: 'other' },
    ];
    const data = (extra: Partial<ReviewData>): ReviewData => ({
      accounts: [account('a-tbc', 'Карта TBC'), account('a-saderat', 'Saderat')], records: [], moves: [], categories: CATEGORIES,
      learnedMerchants: new Map(), links: new Map(), ...extra,
    });
    const CARDS = [{ cardLast4: '1111', accountId: 'a-tbc' }, { cardLast4: '2222', accountId: 'a-saderat' }];

    /** The statement's row of the same transfer: TBC writes it in UTC, the parser gives the local moment. */
    const statementRow: StatementOperation = {
      source: 'tbc', externalId: 'tbc:1234567890', cardLast4: '1111', occurredAt: '2026-12-01T10:15:30+05:00', amountMinor: 150000,
      currency: 'UZS', direction: 'debit', kind: 'own_transfer', merchant: '', pending: false, status: 'completed', statusLabel: 'Завершено',
    };

    it('a transfer the statement wrote as a move is already there, both sides', () => {
      // What the commit (#626) writes for the statement's transfer: the move at the bank's moment
      const move: AccountMove = {
        id: 'm1', userId: USER, kind: 'transfer', fromAccountId: 'a-tbc', toAccountId: 'a-saderat',
        fromAmountMinor: statementRow.amountMinor, toAmountMinor: statementRow.amountMinor, dealRateMinor: null, cbuRateMinor: null,
        date: '2026-12-01', note: null, createdAt: new Date(statementRow.occurredAt), deletedAt: null,
      };
      const review = reviewStatement({ operations: parsed(RECEIPTS.tbcOwnTransfer).operations, cards: CARDS }, data({ moves: [move] }));
      expect(review.already).toEqual([
        expect.objectContaining({ accountId: 'a-tbc', match: { kind: 'move', id: 'm1', source: null, by: 'time' } }),
        expect.objectContaining({ accountId: 'a-saderat', match: { kind: 'move', id: 'm1', source: null, by: 'time' } }),
      ]);
      expect([...review.new, ...review.transfer, ...review.ask, ...review.skip]).toEqual([]);
    });

    it('a debit the statement wrote as a record is already there', () => {
      const record: Transaction = {
        id: 'r1', userId: USER, accountId: 'a-tbc', amount: 1500, amountMinor: 150000, currency: 'UZS', type: 'expense',
        date: '2026-12-01', createdAt: statementRow.occurredAt, source: 'statement',
        merchant: '', category: 'Другое', categoryId: 'c-other', description: '',
      };
      const [debit] = parsed(RECEIPTS.tbcOwnTransfer).operations;
      const review = reviewStatement({ operations: [debit], cards: CARDS }, data({ records: [record] }));
      expect(review.already).toEqual([expect.objectContaining({ match: expect.objectContaining({ kind: 'record', id: 'r1', by: 'time' }) })]);
    });

    it('the receipt first, then the statement: the bank row finds the record the receipt wrote (#647)', () => {
      const [payment] = parsed(withType('Онлайн-транзакция', ['Имя DEMO SHOP', 'Счёт', 'Банк TBC Bank'])).operations;
      // What the commit wrote for the receipt: a record of its own, `source: receipt`, at the receipt's moment
      const written: Transaction = {
        id: 'r-receipt', userId: USER, accountId: 'a-tbc', amount: 1500, amountMinor: payment.amountMinor, currency: 'UZS',
        type: 'expense', date: '2026-12-01', createdAt: payment.occurredAt, source: 'receipt',
        merchant: payment.merchant, category: 'Другое', categoryId: 'c-other', description: '',
      };
      const bankRow: StatementOperation = { ...statementRow, kind: 'purchase', merchant: 'DEMO SHOP' };
      const review = reviewStatement({ operations: [bankRow], cards: CARDS }, data({ records: [written] }));
      expect(review.already).toEqual([
        expect.objectContaining({ match: expect.objectContaining({ kind: 'record', id: 'r-receipt', source: 'receipt' }) }),
      ]);
      expect([...review.new, ...review.transfer, ...review.ask]).toEqual([]);
    });

    it('without the statement, the two own cards make one move', () => {
      const review = reviewStatement({ operations: parsed(RECEIPTS.tbcOwnTransfer).operations, cards: CARDS }, data({}));
      expect(review.transfer).toEqual([expect.objectContaining({
        fromAccountId: 'a-tbc', toAccountId: 'a-saderat', amountMinor: 150000, reason: 'pair',
      })]);
    });
  });
});
