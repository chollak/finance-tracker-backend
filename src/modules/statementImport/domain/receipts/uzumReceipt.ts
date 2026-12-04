import { amountAfter, cardOfText, dateTimeAfter, dateTimeOfText, valueAfter } from './receiptDocument';
import { occurredAtFromLocal } from '../statementCells';
import { ReceiptRule } from './receiptRule';

/** A legal form at the start of a line: the supplier's name («OOO "…"», «ООО …», «АО …», «MChJ …»). */
const LEGAL_FORM = /^(?:ooo|ооо|ao|ао|оао|чп|ип|mchj|xk|мчж|yatt)\b/;

/**
 * Uzum's receipt of a payment for a service (#629), a PDF named «<card mask>_DD.MM.YYYY_HH.MM.SS_uzum.pdf»: the
 * supplier's line («OOO …»), «Пункт обслуживания», «Терминал», «Время создания» / «Время оплаты» «DD.MM.YYYY
 * HH:MM:SS», «Карта: 4466 13** **** NNNN», «Стоимость услуги», «Сумма платежа: 2 500.00 сум». No number of its own:
 * the id is made of the terminal, the time of payment, the card and the amount.
 */
export const uzumReceipt: ReceiptRule = {
  bank: 'uzum',

  recognizes: doc => /uzum/.test(doc.fileName) || (/пункт обслуживания/.test(doc.text) && /сумма платежа/.test(doc.text)),

  mentions: doc => /\buzum\b/.test(doc.text),

  read: doc => {
    const occurredAt = dateTimeAfter(doc, [/время оплаты/, /время создания/]) ?? dateTimeOfText(doc.fileName.replace(/_(\d{2})\.(\d{2})\.(\d{2})_/, ' $1:$2:$3 '));
    const card = cardOfText(valueAfter(doc, [/карта/]));
    const amountMinor = amountAfter(doc, [/сумма платежа/, /стоимость услуги/]);
    if (occurredAt === null || card === null || amountMinor === null || amountMinor <= 0) return 'incomplete';
    const supplierLine = doc.lines.find((_, index) => LEGAL_FORM.test(doc.normalized[index])) ?? '';
    const point = valueAfter(doc, [/пункт обслуживания/]) ?? '';
    const terminal = valueAfter(doc, [/терминал/]) ?? '';
    return {
      bank: 'uzum',
      receiptId: null,
      kind: 'payment',
      occurredAt,
      amountMinor,
      totalMinor: null,
      from: card,
      to: null,
      merchant: point || supplierLine,
      statusLabel: valueAfter(doc, [/статус/]) ?? '',
      // The time as read, not as written: when neither the terminal nor the time of payment is read, two payments of
      // one amount, card and shop on different days still differ by the time of creation or of the file's name
      rawKey: [terminal, occurredAtFromLocal(occurredAt), card.last4, String(amountMinor), point || supplierLine],
    };
  },
};
