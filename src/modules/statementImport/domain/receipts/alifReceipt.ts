import { amountAfter, cardAfter, dateTimeAfter, valueAfter } from './receiptDocument';
import { ReceiptRule } from './receiptRule';

/**
 * Alif's receipt (#629), usually a picture: «Отправитель Имя UZCARD**NNNN», «Получатель Имя UZCARD**NNNN», «Номер
 * транзакции» (digits), «Дата и время DD.MM.YYYY HH:MM», «Сумма 8 000 сум», «Комиссия 0%», «Итого», the stamp
 * «ИСПОЛНЕНО». A picture puts the holder's name and the card on two rows beside the label (`cardAfter`). A payment
 * names a service instead of a recipient's card.
 */
export const alifReceipt: ReceiptRule = {
  bank: 'alif',

  recognizes: doc => /alif/.test(doc.fileName) || (/исполнено/.test(doc.text) && /номер транзакции/.test(doc.text)),

  mentions: doc => /\balif\b|алиф/.test(doc.text),

  read: doc => {
    const occurredAt = dateTimeAfter(doc, [/дата и время/, /дата/]);
    const from = cardAfter(doc, [/отправитель/, /карта списания/, /карта/]);
    const to = cardAfter(doc, [/получатель/]);
    const amountMinor = amountAfter(doc, [/сумма перевода/, /сумма платежа/, /сумма/]);
    if (occurredAt === null || from === null || amountMinor === null || amountMinor <= 0) return 'incomplete';
    const transfer = to !== null;
    return {
      bank: 'alif',
      receiptId: valueAfter(doc, [/номер транзакции/, /номер чека/])?.replace(/\s+/g, '') || null,
      kind: transfer ? 'transfer' : 'payment',
      occurredAt,
      amountMinor,
      totalMinor: amountAfter(doc, [/итого/]),
      from,
      to,
      merchant: transfer ? '' : valueAfter(doc, [/получатель/, /поставщик/, /услуга/]) ?? '',
      statusLabel: /исполнено/.test(doc.text) ? 'ИСПОЛНЕНО' : valueAfter(doc, [/статус/]) ?? '',
      rawKey: [],
    };
  },
};
