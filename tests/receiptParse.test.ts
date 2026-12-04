import { parseReceiptText } from '../src/modules/statementImport/domain/receipts/parseReceipt';
import { parseReviewRequest } from '../src/modules/statementImport/domain/reviewRequest';
import { isStatementExternalId, statementClientId } from '../src/modules/statementImport/domain/statementCommit';
import { isClientId } from '../src/modules/transaction/domain/clientId';
import { RECEIPTS } from './fixtures/receipts';

/**
 * #629: a bank's receipt, as the phone reads its text (PDFKit for a PDF, Vision for a picture), becomes operations of
 * a statement (#624). Made-up receipts only, laid out as the real ones the coordinator saw: label and value on one line,
 * after a colon, or on the next line.
 */

function parsed(text: string, fileName?: string) {
  const result = parseReceiptText(text, fileName);
  if ('reason' in result) throw new Error(`refused: ${result.reason}`);
  return result;
}

describe('bank receipts as operations (#629)', () => {
  describe('Payme, «Перевод между картами»', () => {
    it('gives the debit of the sender and the credit of the recipient, at the local time of the receipt', () => {
      const receipt = parsed(RECEIPTS.paymeTransfer);
      expect(receipt.source).toBe('receipt');
      expect(receipt.bank).toBe('payme');
      expect(receipt.operations).toEqual([
        {
          source: 'receipt', externalId: 'receipt:payme:3fa9c0d2e1b4a7', cardLast4: '1111', occurredAt: '2026-11-12T14:05:33+05:00',
          amountMinor: 200000, currency: 'UZS', direction: 'debit', kind: 'card_transfer', merchant: 'Пётр П.',
          pending: false, status: 'completed', statusLabel: 'Перевод отправлен',
        },
        {
          source: 'receipt', externalId: 'receipt:payme:3fa9c0d2e1b4a7:to', cardLast4: '2222', occurredAt: '2026-11-12T14:05:33+05:00',
          amountMinor: 200000, currency: 'UZS', direction: 'credit', kind: 'card_transfer', merchant: 'Иван И.',
          pending: false, status: 'completed', statusLabel: 'Перевод отправлен',
        },
      ]);
    });

    it('reads the same receipt with labels and values on one line', () => {
      const oneLine = parsed(RECEIPTS.paymeTransferOneLine);
      expect(oneLine.operations.map(op => [op.externalId, op.cardLast4, op.amountMinor, op.merchant])).toEqual([
        ['receipt:payme:3fa9c0d2e1b4a7', '1111', 200000, 'Пётр П.'],
        ['receipt:payme:3fa9c0d2e1b4a7:to', '2222', 200000, 'Иван И.'],
      ]);
    });

    it('keeps the pair equal and gives the fee as a purchase of its own', () => {
      const receipt = parsed(RECEIPTS.paymeTransferWithFee);
      expect(receipt.operations.map(op => [op.externalId, op.direction, op.kind, op.amountMinor, op.merchant])).toEqual([
        ['receipt:payme:a1b2c3', 'debit', 'card_transfer', 1000000, 'Пётр П.'],
        ['receipt:payme:a1b2c3:to', 'credit', 'card_transfer', 1000000, 'Иван И.'],
        ['receipt:payme:a1b2c3:fee', 'debit', 'purchase', 10000, 'Комиссия Payme'],
      ]);
    });
  });

  describe('Uzum, payment for a service', () => {
    it('gives a purchase at the time of payment, with the point of service as the merchant', () => {
      const receipt = parsed(RECEIPTS.uzumPayment, '446613******0455_03.12.2026_09.15.04_uzum.pdf');
      expect(receipt.bank).toBe('uzum');
      expect(receipt.operations).toHaveLength(1);
      expect(receipt.operations[0]).toMatchObject({
        cardLast4: '0455', occurredAt: '2026-12-03T09:15:04+05:00', amountMinor: 250000, direction: 'debit', kind: 'purchase',
        merchant: 'DEMO SERVICE TASHKENT', status: 'completed',
      });
      expect(receipt.operations[0].externalId).toMatch(/^receipt:uzum:[0-9a-f]{20}$/);
    });

    it('has no number of its own: the same receipt gives the same id, another payment another', () => {
      const first = parsed(RECEIPTS.uzumPayment).operations[0].externalId;
      expect(parsed(RECEIPTS.uzumPayment).operations[0].externalId).toBe(first);
      const later = RECEIPTS.uzumPayment.replace('09:15:04', '09:20:11');
      expect(parsed(later).operations[0].externalId).not.toBe(first);
    });

    it('is told by the file name too and takes the time from it when the text has none', () => {
      const noTimes = RECEIPTS.uzumPayment.split('\n').filter(line => !/^Время/.test(line)).join('\n').replace(/Uzum/g, '');
      const receipt = parsed(noTimes, '446613******0455_03.12.2026_09.15.04_uzum.pdf');
      expect(receipt.operations[0].occurredAt).toBe('2026-12-03T09:15:04+05:00');
    });
  });

  describe('Alif, a picture read by Vision', () => {
    it('gives the transfer from card to card by the transaction number', () => {
      const receipt = parsed(RECEIPTS.alifTransfer);
      expect(receipt.bank).toBe('alif');
      expect(receipt.operations.map(op => [op.externalId, op.cardLast4, op.direction, op.amountMinor, op.merchant, op.occurredAt])).toEqual([
        ['receipt:alif:123456789012', '1111', 'debit', 800000, 'Пётр П.', '2026-12-05T18:40:00+05:00'],
        ['receipt:alif:123456789012:to', '3333', 'credit', 800000, 'Иван И.', '2026-12-05T18:40:00+05:00'],
      ]);
      expect(receipt.operations[0]).toMatchObject({ status: 'completed', statusLabel: 'ИСПОЛНЕНО' });
    });

    it("reads Vision's rows with the value after the label", () => {
      const receipt = parsed(RECEIPTS.alifTransferRows);
      expect(receipt.operations.map(op => [op.externalId, op.cardLast4, op.amountMinor])).toEqual([
        ['receipt:alif:123456789012', '1111', 800000],
        ['receipt:alif:123456789012:to', '3333', 800000],
      ]);
    });
  });

  it('marks a declined receipt as not completed: the review leaves it out', () => {
    const declined = RECEIPTS.paymeTransfer.replace('Перевод отправлен', 'Перевод отклонён');
    expect(parsed(declined).operations[0]).toMatchObject({ status: 'other', statusLabel: 'Перевод отклонён' });
  });

  it('refuses a text no bank rule knows, and a known receipt without its amount', () => {
    expect(parseReceiptText('Кассовый чек\nМагазин у дома\nИтого 5 000\n')).toEqual({ reason: 'unknown_format' });
    const noAmount = RECEIPTS.paymeTransfer.split('\n').filter(line => !/сум/.test(line)).join('\n');
    expect(parseReceiptText(noAmount)).toEqual({ reason: 'incomplete' });
  });

  it('gives ids the commit takes, whose client ids fit, and operations the review takes', () => {
    const all = [RECEIPTS.paymeTransferWithFee, RECEIPTS.uzumPayment, RECEIPTS.alifTransfer].flatMap(text => parsed(text).operations);
    for (const op of all) {
      expect(isStatementExternalId(op.externalId)).toBe(true);
      expect(isClientId(statementClientId(op.externalId))).toBe(true);
    }
    const review = parseReviewRequest({ operations: all, cards: [] });
    expect(review).not.toBeInstanceOf(Error);
  });

  it('hashes a bank number too long for a client id', () => {
    const long = RECEIPTS.paymeTransfer.replace('3fa9c0d2e1b4a7', 'f'.repeat(48));
    const [op] = parsed(long).operations;
    expect(op.externalId).toMatch(/^receipt:payme:[0-9a-f]{20}$/);
    expect(isClientId(statementClientId(`${op.externalId}:fee`))).toBe(true);
  });
});
