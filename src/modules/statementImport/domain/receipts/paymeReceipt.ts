import { amountAfter, cardAfter, dateTimeAfter, valueAfter, wrappedValueAfter } from './receiptDocument';
import { ReceiptRule } from './receiptRule';

/**
 * Payme's receipt (#629), «Перевод между картами» and payments: «DD/MM/YYYY, HH:MM:SS» local time, «Карта отправителя
 * **NNNN · Имя», «Карта получателя **NNNN · Имя», «Комиссия», «Сумма перевода», «Итого», «Статус: …», «Платёжная
 * организация АО "Payme"», «Номер квитанции» (24 hex digits, a picture wraps its tail onto the next row). A payment has no recipient's card: its other side is the service.
 */
/** Payme's receipt number: 24 hex digits; a picture may wrap its tail onto the next row. */
const RECEIPT_NUMBER_LENGTH = 24;
const HEX = /^[0-9a-f]+$/i;

export const paymeReceipt: ReceiptRule = {
  bank: 'payme',

  recognizes: doc => /^платежная организация\b.*\bpayme\b/m.test(doc.text),

  mentions: doc => /\bpayme\b/.test(doc.text) && /номер квитанции|карта отправителя|сумма перевода/.test(doc.text),

  read: doc => {
    const occurredAt = dateTimeAfter(doc, [/дата( и время)?/]);
    const from = cardAfter(doc, [/карта отправителя/, /карта списания/, /с карты/]);
    const to = cardAfter(doc, [/карта получателя/, /на карту/]);
    const amountMinor = amountAfter(doc, [/сумма перевода/, /сумма платежа/, /сумма оплаты/, /сумма/]);
    if (occurredAt === null || from === null || amountMinor === null || amountMinor <= 0) return 'incomplete';
    const transfer = to !== null || /перевод/.test(doc.normalized[0] ?? '');
    return {
      bank: 'payme',
      receiptId: wrappedValueAfter(doc, [/номер квитанции/, /номер чека/], HEX, RECEIPT_NUMBER_LENGTH)?.replace(/\s+/g, '') || null,
      kind: transfer ? 'transfer' : 'payment',
      occurredAt,
      amountMinor,
      totalMinor: amountAfter(doc, [/итого/]),
      from,
      to,
      merchant: transfer ? '' : valueAfter(doc, [/поставщик/, /получатель/, /услуга/]) ?? '',
      statusLabel: valueAfter(doc, [/статус/]) ?? '',
      rawKey: [],
    };
  },
};
