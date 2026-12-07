import { parseReceiptText } from '../src/modules/statementImport/domain/receipts/parseReceipt';
import { receiptDocumentOf } from '../src/modules/statementImport/domain/receipts/receiptDocument';
import { uzumReceipt } from '../src/modules/statementImport/domain/receipts/uzumReceipt';
import { amountOfText, cardAfter, cardOfText } from '../src/modules/statementImport/domain/receipts/receiptDocument';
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
    it("gives a purchase at the time of payment, with the supplier's name as the merchant", () => {
      const receipt = parsed(RECEIPTS.uzumPayment, '446613******0455_03.12.2026_09.15.04_uzum.pdf');
      expect(receipt.bank).toBe('uzum');
      expect(receipt.operations).toHaveLength(1);
      expect(receipt.operations[0]).toMatchObject({
        cardLast4: '0455', occurredAt: '2026-12-03T09:15:04+05:00', amountMinor: 250000, direction: 'debit', kind: 'purchase',
        merchant: 'OOO "DEMO SERVICE"', status: 'completed',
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

  describe('review of PR #642', () => {
    /** An Alif receipt to a shop: the recipient is a service, not a card. */
    const alifPaymentTo = (recipient: string, extra: string[] = []) => [
      'ИСПОЛНЕНО',
      'Отправитель Иван И. UZCARD**1111',
      `Получатель ${recipient}`,
      'Номер транзакции 123456789099',
      ...extra,
      'Дата и время 05.12.2026 18:40',
      'Сумма 8 000 сум',
      'Итого 8 000 сум',
    ].join('\n');

    describe('a card mask is read in linear time', () => {
      it.each([
        ['a run of «x»', 'x'.repeat(20_000)],
        ['a run of «*»', '*'.repeat(20_000)],
        ['a run of «•»', '•'.repeat(20_000)],
        ['digits and a run of «*»', `12${'*'.repeat(20_000)}`],
        ['digits, «**» and a run of «* »', `12**${'* '.repeat(10_000)}`],
      ])('%s', (_name, run) => {
        const value = `Иван И. ${run}`;
        const started = performance.now();
        expect(cardOfText(value)).toBeNull();
        expect(performance.now() - started).toBeLessThan(50);
      });

      it('of a whole receipt', () => {
        const text = RECEIPTS.paymeTransfer.replace('**1111 · Иван И.', `${'x'.repeat(20_000)} · Иван И.`);
        const started = performance.now();
        expect(parseReceiptText(text)).toEqual({ reason: 'incomplete' });
        expect(performance.now() - started).toBeLessThan(100);
      });
    });

    it('reads a mask with spaced stars by its second pattern', () => {
      expect(cardOfText('4466 13** * * 0455')).toEqual({ last4: '0455', name: '4466' });
    });

    describe('an amount is read as groups of thousands', () => {
      it.each([
        ['2 000.00 сум', 200000],
        ['10 100.00 сум', 1010000],
        ['2 500,00 UZS', 250000],
        ['1 234 567 сум', 123456700],
        ['10000 сум', 1000000],
        ['1,000.50', 100050],
        ['8 000 05.12.2026', 800000],
      ])('%s', (text, minor) => {
        expect(amountOfText(text)).toBe(minor);
      });

      it('refuses a number past a safe integer of minor units', () => {
        expect(amountOfText('1'.repeat(400))).toBeNull();
        expect(amountOfText('9'.repeat(20))).toBeNull();
        const huge = RECEIPTS.alifTransferRows.replace(/^Сумма 8 000 сум$/m, `Сумма ${'9'.repeat(20)} сум`);
        expect(parseReceiptText(huge)).toEqual({ reason: 'incomplete' });
      });

      it('does not glue a date OCR put on the amount line', () => {
        const glued = RECEIPTS.alifTransferRows.replace(/^Сумма 8 000 сум$/m, 'Сумма 8 000 05.12.2026');
        expect(parsed(glued).operations[0].amountMinor).toBe(800000);
      });
    });

    it.each([
      ['Payme', RECEIPTS.paymeTransfer.replace('2 000.00 сум\nИтого', '0.00 сум\nИтого')],
      ['Uzum', RECEIPTS.uzumPayment.replace(/2 500\.00/g, '0.00')],
      ['Alif', RECEIPTS.alifTransferRows.replace(/8 000/g, '0')],
    ])('refuses a %s receipt of zero', (_bank, text) => {
      expect(parseReceiptText(text)).toEqual({ reason: 'incomplete' });
    });

    it('marks a receipt «В обработке» as pending', () => {
      const pending = RECEIPTS.paymeTransfer.replace('Перевод отправлен', 'В обработке');
      expect(parsed(pending).operations[0]).toMatchObject({ pending: true, status: 'pending' });
    });

    it('takes a label only at the start of a line', () => {
      const text = RECEIPTS.paymeTransfer.replace('Итого\n', 'Сумма итого к оплате 50 000.00 сум\nИтого\n');
      expect(parsed(text).operations.map(op => op.externalId)).toEqual([
        'receipt:payme:3fa9c0d2e1b4a7',
        'receipt:payme:3fa9c0d2e1b4a7:to',
      ]);
    });

    it("lower-cases Payme's own number: the PDF and the picture give one id", () => {
      const upper = RECEIPTS.paymeTransfer.replace('3fa9c0d2e1b4a7', '3FA9C0D2E1B4A7');
      expect(parsed(upper).operations[0].externalId).toBe('receipt:payme:3fa9c0d2e1b4a7');
    });

    describe('the id of an Uzum receipt', () => {
      const idOf = (text: string) => parsed(text).operations[0].externalId;

      it.each([
        ['terminal', 'Терминал: 90000001', 'Терминал: 90000002'],
        ['card', '0455', '0456'],
        ['amount', 'Сумма платежа: 2 500.00 сум', 'Сумма платежа: 2 600.00 сум'],
        ['point of service', 'DEMO SERVICE TASHKENT', 'DEMO SERVICE SAMARKAND'],
      ])('changes with its %s', (_field, from, to) => {
        expect(idOf(RECEIPTS.uzumPayment.replace(from, to))).not.toBe(idOf(RECEIPTS.uzumPayment));
      });

      it('differs for payments on different days when neither terminal nor time of payment is read', () => {
        const unread = RECEIPTS.uzumPayment.split('\n').filter(line => !/^(Терминал|Время оплаты)/.test(line)).join('\n');
        const nextDay = unread.replace('03.12.2026', '04.12.2026');
        expect(idOf(unread)).not.toBe(idOf(nextDay));
        expect(idOf(unread)).toBe(idOf(unread));
      });
    });

    describe('the bank is told by its own labels before a name in the text', () => {
      it('an Alif payment to «Uzum Market» is Alif', () => {
        const receipt = parsed(alifPaymentTo('Uzum Market'));
        expect(receipt.bank).toBe('alif');
        expect(receipt.operations[0]).toMatchObject({
          externalId: 'receipt:alif:123456789099', kind: 'purchase', merchant: 'Uzum Market', amountMinor: 800000,
        });
      });

      it('an Alif payment to «Payme» with a receipt number is Alif', () => {
        const receipt = parsed(alifPaymentTo('Payme', ['Номер квитанции 77aa']));
        expect(receipt.bank).toBe('alif');
        expect(receipt.operations[0]).toMatchObject({ externalId: 'receipt:alif:123456789099', merchant: 'Payme' });
      });

      it('tries the next rule that knows the text when one cannot read it', () => {
        const noStamp = alifPaymentTo('Uzum Market').replace('ИСПОЛНЕНО', 'Alif');
        expect(parsed(noStamp).bank).toBe('alif');
      });
    });
  });

  describe('rows of a picture, as the phone sends them (second review of PR #642)', () => {
    it('reads Payme with the card under its label and the receipt number wrapped onto the next row', () => {
      const receipt = parsed(RECEIPTS.paymeTransferPhoto);
      expect(receipt.bank).toBe('payme');
      expect(receipt.operations.map(op => [op.externalId, op.cardLast4, op.direction, op.amountMinor, op.merchant, op.occurredAt, op.statusLabel])).toEqual([
        ['receipt:payme:3fa9c0d2e1b4a7c5d6e7f809', '1111', 'debit', 200000, 'Пётр П.', '2026-11-12T14:05:33+05:00', 'Перевод отправлен'],
        ['receipt:payme:3fa9c0d2e1b4a7c5d6e7f809:to', '2222', 'credit', 200000, 'Иван И.', '2026-11-12T14:05:33+05:00', 'Перевод отправлен'],
      ]);
    });

    it('gives the picture and the PDF of one Payme receipt one id', () => {
      const pdf = RECEIPTS.paymeTransfer.replace('3fa9c0d2e1b4a7', '3fa9c0d2e1b4a7c5d6e7f809');
      expect(parsed(RECEIPTS.paymeTransferPhoto).operations[0].externalId).toBe(parsed(pdf).operations[0].externalId);
    });

    it('takes no more of the next rows than a Payme number holds', () => {
      const whole = RECEIPTS.paymeTransferPhoto.replace('3fa9c0d2e1b4a7c5d6e7\nf809', '3fa9c0d2e1b4a7c5d6e7f809\n2026');
      expect(parsed(whole).operations[0].externalId).toBe('receipt:payme:3fa9c0d2e1b4a7c5d6e7f809');
    });

    it("reads Uzum with the supplier's name as the merchant, not the number of the point of service", () => {
      const receipt = parsed(RECEIPTS.uzumPaymentPhoto);
      expect(receipt.bank).toBe('uzum');
      expect(receipt.operations).toHaveLength(1);
      expect(receipt.operations[0]).toMatchObject({
        cardLast4: '0455', occurredAt: '2026-12-03T09:15:04+05:00', amountMinor: 250000, kind: 'purchase', merchant: 'OOO DEMO SERVIS T',
      });
    });

    it.each([
      ['the name a row above the label and the card beside it', RECEIPTS.alifTransferPhoto],
      ['the name a row above the label, the card a row below', RECEIPTS.alifTransferPhoto.replace(/\tUZCARD/g, '\nUZCARD')],
      ["the name on the label's row, the card on the next", RECEIPTS.alifTransferNameAboveCard],
    ])('reads Alif with %s as two operations', (_layout, text) => {
      const receipt = parsed(text);
      expect(receipt.bank).toBe('alif');
      expect(receipt.operations.map(op => [op.externalId, op.cardLast4, op.direction, op.amountMinor, op.merchant, op.occurredAt])).toEqual([
        ['receipt:alif:123456789012', '1111', 'debit', 800000, 'Пётр П.', '2026-12-05T18:40:00+05:00'],
        ['receipt:alif:123456789012:to', '3333', 'credit', 800000, 'Иван И.', '2026-12-05T18:40:00+05:00'],
      ]);
    });

    it('keeps the pieces of a row apart: a tab is never a group of thousands', () => {
      expect(amountOfText('8\t000 сум')).toBe(800);
      expect(receiptDocumentOf('Сумма\t  8 000 сум \t\n\n').lines).toEqual(['Сумма\t8 000 сум']);
    });

    it.each([
      ['05.12.2026 8 000', 800000],
      ['05.12.2026\t8 000 сум', 800000],
      ['05.12.2026 18:40 8 000 сум', 800000],
    ])('does not read a date before the amount as the amount: %s', (text, minor) => {
      expect(amountOfText(text)).toBe(minor);
    });

    it('reads a date before the amount on the amount row of a receipt', () => {
      const text = RECEIPTS.alifTransferPhoto.replace('Сумма\t8 000 сум', 'Сумма\t05.12.2026\t8 000 сум');
      expect(parsed(text).operations[0].amountMinor).toBe(800000);
    });

    it.each(['8 000.000', '1 234.567 сум', '1.234 567'])('refuses an amount whose groups are split by different marks: %s', text => {
      expect(amountOfText(text)).toBeNull();
    });

    it("reads a Payme payment to «Uzum Market» as Payme's though Uzum's rule could read it too", () => {
      const text = [
        'Оплата услуг',
        '12/11/2026, 14:05:33',
        'Карта отправителя\t**1111 • Иван И.',
        'Поставщик\tUzum Market',
        'Сумма платежа\t2 000.00 сум',
        'Статус\tУспешно',
        'Платёжная организация\tAO "Payme"',
        'Номер квитанции\tab12cd',
      ].join('\n');
      expect(uzumReceipt.mentions(receiptDocumentOf(text))).toBe(true);
      expect(uzumReceipt.read(receiptDocumentOf(text))).not.toBe('incomplete');
      const receipt = parsed(text);
      expect(receipt.bank).toBe('payme');
      expect(receipt.operations).toEqual([expect.objectContaining({
        externalId: 'receipt:payme:ab12cd', kind: 'purchase', cardLast4: '1111', merchant: 'Uzum Market', amountMinor: 200000,
      })]);
    });
  });

  describe('review of PR #642, what was left (#647)', () => {
    it.each(['18:40\t8 000', '18:40 8 000 сум', '2026-12-05\t8 000', '2026-12-05 18:40\t8 000 сум'])(
      'refuses an amount after a time or an ISO date rather than read a wrong one: %s',
      text => {
        expect(amountOfText(text)).toBeNull();
      }
    );

    it('a receipt with the time before the amount on its row is incomplete, not 18 сум', () => {
      const text = RECEIPTS.alifTransferPhoto.replace('Сумма\t8 000 сум', 'Сумма\t18:40\t8 000 сум');
      expect(parseReceiptText(text)).toEqual({ reason: 'incomplete' });
    });

    it('takes the line above the label as the holder only when it looks like a name (HOLDER_NAME)', () => {
      const cardWithAbove = (above: string) => cardAfter(receiptDocumentOf([above, 'Отправитель', 'UZCARD**1111'].join('\n')), [/отправитель/]);
      expect(cardWithAbove('Иван И.')).toEqual({ last4: '1111', name: 'Иван И.' });
      expect(cardWithAbove('Петрова А.Б.')).toEqual({ last4: '1111', name: 'Петрова А.Б.' });
      for (const notAName of ['ИСПОЛНЕНО', '05.12.2026 18:40', 'Сумма 8 000 сум', 'Номер транзакции']) {
        expect(cardWithAbove(notAName)).toEqual({ last4: '1111', name: '' });
      }
    });

    it('reads no card through the row of another label', () => {
      const doc = receiptDocumentOf(['Карта отправителя', 'Карта получателя', '**2222 • Пётр П.'].join('\n'));
      expect(cardAfter(doc, [/карта отправителя/])).toBeNull();
      expect(cardAfter(doc, [/карта получателя/])).toEqual({ last4: '2222', name: 'Пётр П.' });
      // The name on the label's row and the card on the next — as Alif's picture — still read
      const split = receiptDocumentOf(['Отправитель\tИван И.', 'UZCARD**1111'].join('\n'));
      expect(cardAfter(split, [/отправитель/])).toEqual({ last4: '1111', name: 'Иван И.' });
      const throughLabel = receiptDocumentOf(['Отправитель\tИван И.', 'Сумма 8 000 сум', 'UZCARD**1111'].join('\n'));
      expect(cardAfter(throughLabel, [/отправитель/])).toBeNull();
    });

    it('a short Payme number does not take the row of digits under it', () => {
      const short = RECEIPTS.paymeTransferPhoto.replace('3fa9c0d2e1b4a7c5d6e7\nf809', 'a1b2c3\n2026');
      expect(parsed(short).operations[0].externalId).toBe('receipt:payme:a1b2c3');
    });

    it("keeps out of the merchant only the bank's own line: a supplier named Uzum keeps its name", () => {
      const market = RECEIPTS.uzumPayment.replace('OOO "DEMO SERVICE"', 'OOO "UZUM MARKET"');
      expect(parsed(market).operations[0].merchant).toBe('OOO "UZUM MARKET"');
      const bankLine = RECEIPTS.uzumPayment.replace('Uzum Bank', 'АО "Uzum Bank"');
      expect(parsed(bankLine).operations[0].merchant).toBe('OOO "DEMO SERVICE"');
      const onlyBank = RECEIPTS.uzumPayment.replace('Uzum Bank', 'АО "Uzum Bank"').replace('OOO "DEMO SERVICE"\n', '');
      expect(parsed(onlyBank).operations[0].merchant).toBe('DEMO SERVICE TASHKENT');
    });
  });

});
