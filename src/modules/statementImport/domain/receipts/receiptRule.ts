import { DateTimeParts } from '../statementCells';
import { ReceiptDocument } from './receiptDocument';

/** The banks whose receipts Kapelka reads (#629, TBC #648). */
export type ReceiptBank = 'payme' | 'uzum' | 'alif' | 'tbc';

export const RECEIPT_BANKS: readonly ReceiptBank[] = ['payme', 'uzum', 'alif', 'tbc'];

/** A card of the receipt and its holder's name as the receipt writes it ('' when it has none). */
export interface ReceiptCard {
  last4: string;
  name: string;
}

/**
 * What a rule reads of one receipt; one operation of the bank — a transfer from card to card or a payment from a card.
 * Everything else (ids, operations, the fee) is made of it the same way for every bank (`parseReceipt.ts`).
 */
export interface ReceiptFields {
  bank: ReceiptBank;
  /** The bank's own number of the receipt or transaction; null when the receipt has none — the id is made of its fields. */
  receiptId: string | null;
  /**
   * `transfer` — card to card (`from` and maybe `to`); `own_transfer` — the same between the user's own cards, as the
   * bank says (TBC, #648) or the holder's name on both sides (Uzum Bank, #650); `payment` — for a service or in a shop (`merchant`).
   */
  kind: 'transfer' | 'own_transfer' | 'payment';
  /** Local Tashkent time, as every bank in Uzbekistan writes its receipts. */
  occurredAt: DateTimeParts;
  /** What reached the other side, in minor units of sums. */
  amountMinor: number;
  /** What left the card with the fee, when the receipt writes it; above `amountMinor` — the difference is the fee. */
  totalMinor: number | null;
  /** What the recipient's card got, when the receipt writes it apart from what was sent (Uzum Bank, #650); else `amountMinor`. */
  creditMinor?: number;
  from: ReceiptCard | null;
  to: ReceiptCard | null;
  /** The shop or service of a payment; '' for a transfer. */
  merchant: string;
  /** The state as written («Перевод отправлен», «ИСПОЛНЕНО»); '' when none. */
  statusLabel: string;
  /** The fields an id is made of when there is no `receiptId`; the time as read, the rest as written. */
  rawKey: string[];
}

/** Recognised, but a field every operation needs (time, amount, card) is not in the text. */
export type ReceiptRuleResult = ReceiptFields | 'incomplete';

/**
 * One bank's receipts: how to tell them by their text and file name, and how to read them. A bank's name in the text
 * is weak — it is also a shop or a service another bank's receipt pays («Uzum Market», «Payme») — so the bank's own
 * labels are asked first (`recognizes`), its name only after (`mentions`).
 */
export interface ReceiptRule {
  bank: ReceiptBank;
  /** The bank's own labels or its file name: the receipt is this bank's. */
  recognizes(doc: ReceiptDocument): boolean;
  /** The bank's name in the text: maybe this bank's, maybe a shop of that name on another's. */
  mentions(doc: ReceiptDocument): boolean;
  read(doc: ReceiptDocument): ReceiptRuleResult;
}
