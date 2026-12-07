import { createHash } from 'crypto';
import { normalizeText, occurredAtFromLocal } from '../statementCells';
import { StatementOperation, StatementStatus } from '../statementOperation';
import { alifReceipt } from './alifReceipt';
import { paymeReceipt } from './paymeReceipt';
import { tbcReceipt } from './tbcReceipt';
import { uzumTransferReceipt } from './uzumTransferReceipt';
import { ReceiptDocument, receiptDocumentOf } from './receiptDocument';
import { ReceiptBank, ReceiptFields, ReceiptRule } from './receiptRule';
import { uzumReceipt } from './uzumReceipt';

/**
 * The banks' rules, tried in this order: those that know the text by their own labels, then those that only see their
 * name in it (`candidateRules`). A new bank is one more file here, with its test (docs/knowledge-base/07-data-flow/statement-import.md, «Чек банка»).
 */
export const RECEIPT_RULES: readonly ReceiptRule[] = [paymeReceipt, uzumTransferReceipt, uzumReceipt, alifReceipt, tbcReceipt];

/** What the phone sends at most: a receipt is a page, a few hundred characters; Vision's text of a long screenshot — a few thousand. */
export const RECEIPT_TEXT_MAX_LENGTH = 20000;

/** A receipt as operations of a statement (#629): the same review (#625) and commit (#626) take them. */
export interface ParsedReceipt {
  source: 'receipt';
  bank: ReceiptBank;
  operations: StatementOperation[];
  warnings: [];
}

/** `unknown_format` — no rule recognised the text; `incomplete` — recognised, but its time, amount or card is not there. */
export type ReceiptRefusalReason = 'unknown_format' | 'incomplete';

/** The bank's number fits a client id (`stmt-receipt-<bank>-<id>-fee`, 64 characters) up to this length; a longer one is hashed. */
const RECEIPT_ID_MAX_LENGTH = 32;
const HASH_HEX_LENGTH = 20;

const hash = (parts: unknown): string => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, HASH_HEX_LENGTH);

/**
 * The id of the receipt's operation: the bank's own number when it has one (`receipt:payme:3fa9c0d2`), otherwise a
 * hash of the fields the rule names as written (`receipt:uzum:<20 hex>`). Sharing the same receipt again gives the same
 * id, so the ledger of commits (#626) answers «already written».
 */
function receiptIdOf(fields: ReceiptFields): string {
  // Lower case: the PDF and Vision's picture of one receipt may write its hex number in either case
  const own = (fields.receiptId ?? '').replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  if (own !== '' && own.length <= RECEIPT_ID_MAX_LENGTH) return own;
  if (own !== '') return hash([fields.bank, own]);
  const key = fields.rawKey.length > 0
    ? fields.rawKey
    : [fields.from?.last4 ?? '', occurredAtFromLocal(fields.occurredAt), fields.amountMinor, fields.merchant];
  return hash([fields.bank, ...key]);
}

/** «Перевод отправлен», «ИСПОЛНЕНО», «Успешно» — done; «В обработке» — pending; declined, cancelled, refunded — other. */
function statusOfReceipt(label: string): StatementStatus {
  const word = normalizeText(label);
  if (/отклон|отмен|ошибк|не выполн|неуспеш|возврат|отказ/.test(word)) return 'other';
  if (/ожида|в обработке|обрабатыва/.test(word)) return 'pending';
  return 'completed';
}

const BANK_NAMES: Record<ReceiptBank, string> = { payme: 'Payme', uzum: 'Uzum', alif: 'Alif', tbc: 'TBC' };

/**
 * The operations of one receipt, as a statement's (`StatementOperation`, `source: receipt`):
 * - the debit of the sender's card — `card_transfer` for a transfer (the review asks «Трата или перемещение?»),
 *   `purchase` for a payment;
 * - a transfer to a card also gives the credit of that card (`…:to`): when the user picks an account for it too, the
 *   review pairs the two into a move between own accounts; when the card is a stranger's, the phone leaves it out;
 * - a transfer between own cards (TBC's «Перевод между своими картами», Uzum Bank's of one holder) — both as `own_transfer`: no question, a move;
 * - the fee, when the total is above the amount (`…:fee`), is a purchase of its own: the pair stays equal.
 */
export function operationsOfReceipt(fields: ReceiptFields): StatementOperation[] {
  const base = `receipt:${fields.bank}:${receiptIdOf(fields)}`;
  const transfer = fields.kind !== 'payment';
  const transferKind = fields.kind === 'own_transfer' ? 'own_transfer' : 'card_transfer';
  const status = statusOfReceipt(fields.statusLabel);
  const common = {
    source: 'receipt' as const,
    occurredAt: occurredAtFromLocal(fields.occurredAt),
    currency: 'UZS',
    pending: status === 'pending',
    status,
    statusLabel: fields.statusLabel,
  };
  const operations: StatementOperation[] = [{
    ...common,
    externalId: base,
    cardLast4: fields.from?.last4 ?? null,
    amountMinor: fields.amountMinor,
    direction: 'debit',
    kind: transfer ? transferKind : 'purchase',
    // A transfer names its recipient: by the recipient's card, else as the rule read it (TBC's block without a card, #647)
    merchant: transfer ? fields.to?.name || fields.merchant : fields.merchant,
  }];
  if (transfer && fields.to) {
    operations.push({
      ...common,
      externalId: `${base}:to`,
      cardLast4: fields.to.last4,
      amountMinor: fields.creditMinor ?? fields.amountMinor,
      direction: 'credit',
      kind: transferKind,
      merchant: fields.from?.name ?? '',
    });
  }
  const fee = fields.totalMinor === null ? 0 : fields.totalMinor - fields.amountMinor;
  if (fee > 0) {
    operations.push({
      ...common,
      externalId: `${base}:fee`,
      cardLast4: fields.from?.last4 ?? null,
      amountMinor: fee,
      direction: 'debit',
      kind: 'purchase',
      merchant: `Комиссия ${BANK_NAMES[fields.bank]}`,
    });
  }
  return operations;
}

/** The receipt's text (and the shared file's name) as operations, or why not. */
export function parseReceiptText(text: string, fileName = ''): ParsedReceipt | { reason: ReceiptRefusalReason } {
  const doc = receiptDocumentOf(text, fileName);
  const candidates = candidateRules(doc);
  if (candidates.length === 0) return { reason: 'unknown_format' };
  for (const rule of candidates) {
    const fields = rule.read(doc);
    if (fields !== 'incomplete') return { source: 'receipt', bank: rule.bank, operations: operationsOfReceipt(fields), warnings: [] };
  }
  return { reason: 'incomplete' };
}

/**
 * The rules that may read the text, the banks told by their own labels first, then those only named in it; the first
 * that reads it wins. An Alif receipt paying «Uzum Market» is Alif's; one Alif no longer stamps is still tried by
 * Alif's rule after Uzum's cannot read it.
 */
function candidateRules(doc: ReceiptDocument): ReceiptRule[] {
  const own = RECEIPT_RULES.filter(rule => rule.recognizes(doc));
  const named = RECEIPT_RULES.filter(rule => !own.includes(rule) && rule.mentions(doc));
  return [...own, ...named];
}
