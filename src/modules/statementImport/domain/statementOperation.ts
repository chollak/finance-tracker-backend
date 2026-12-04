/**
 * One operation of a bank statement, whatever file it came from (#624). The matching (#625) and the writing (#626) of
 * the statement import read only this type; the formats of the files stay in their parsers.
 */

/** The file an operation came from: a TBC card statement, a Payme export or a bank's receipt shared to the app (#629). */
export type StatementSource = 'tbc' | 'payme' | 'receipt';

/** Money out of the card (`debit`, «Списание») or into it (`credit`, «Поступление»). */
export type StatementDirection = 'debit' | 'credit';

/**
 * What the row is, as the bank names it:
 * - `purchase` — a payment at a shop or for a service;
 * - `own_transfer` — «Перевод между своими картами»: a move between the user's own cards, not a spending;
 * - `deposit_transfer` — «Перевод средств с депозита» / «на депозит»: a move from or to a deposit;
 * - `card_transfer` — «Перевод с номером карты», Payme's «Перевод на карту / с карты»: money to or from a card number,
 *   a person's or the user's own — the user is asked;
 * - `cash_withdrawal` — «Снятие наличных», Payme's «Выдача наличных»: money from the card to cash, a move to the
 *   cash account rather than a spending;
 * - `cashback` — «Кэшбэк за покупки»: money back from the bank, an income;
 * - `interest` — «Вознаграждение на остаток»: interest on the balance;
 * - `other` — a row of a type the parser does not know: the user is asked.
 */
export type StatementOperationKind =
  | 'purchase' | 'own_transfer' | 'deposit_transfer' | 'card_transfer' | 'cash_withdrawal' | 'cashback' | 'interest' | 'other';

export const STATEMENT_OPERATION_KINDS: readonly StatementOperationKind[] = [
  'purchase', 'own_transfer', 'deposit_transfer', 'card_transfer', 'cash_withdrawal', 'cashback', 'interest', 'other',
];

export interface StatementOperation {
  source: StatementSource;
  /**
   * The same row of a file loaded again gets the same id. TBC writes its own («ID транзакции»): `tbc:<id>`, `tbc:<id>:2`
   * for the id met again in the file. Payme writes none: `payme:<hash of the row's own cells>:<n>`, where `n` counts
   * equal rows within the file (two coffees at the same minute are `:1` and `:2`). The hash is of the cells as written —
   * date, time, card, side, amount, supplier, terminal — not of what the parser makes of them, so a change to the parser
   * keeps the ids; the state of the row is not among them, so a row keeps its id once posted.
   */
  externalId: string;
  /** The last four digits of the card, never more; null when the file does not name the card. */
  cardLast4: string | null;
  /** The moment in Tashkent time with its offset — `2026-11-08T08:02:00+05:00`; the first ten characters are the day. */
  occurredAt: string;
  /** What to write, in minor units of `currency`, always above zero; the sign is `direction`. */
  amountMinor: number;
  /** The currency of `amountMinor`: sums for both files (TBC's «Фактическая сумма», Payme's amounts). */
  currency: string;
  /** The amount in the currency of the purchase, in its major units as the file gives it — only when that currency is not `currency`. */
  originalAmount?: number;
  /** ISO code of the purchase currency (`KZT`, `USD`) — with `originalAmount` only. */
  originalCurrency?: string;
  direction: StatementDirection;
  kind: StatementOperationKind;
  /** The shop or the other side as the file writes it; empty when the file has none. */
  merchant: string;
  /** «Ожидается»: not posted yet, the amount may change. The same as `status === 'pending'`. */
  pending: boolean;
  /**
   * The row's state: `completed` — «Завершено», «Оплачен» or no state at all; `pending` — «Ожидается»; `other` — any
   * other word (declined, cancelled, refunded): the money may not have moved, so matching (#625) leaves the row out.
   */
  status: StatementStatus;
  /** The state as the file writes it («Отклонено»), for the user to see; '' when the file has none. */
  statusLabel: string;
}

export type StatementStatus = 'completed' | 'pending' | 'other';

/** Why a row of the file did not become an operation; the row itself is not repeated (it may hold a card number). */
export type StatementWarningCode = 'no_date' | 'no_amount' | 'no_direction';

export interface StatementWarning {
  /** The row's number in the sheet, as Excel shows it. */
  row: number;
  code: StatementWarningCode;
}

export interface ParsedStatement {
  source: StatementSource;
  operations: StatementOperation[];
  warnings: StatementWarning[];
}

/** Why a whole file was not read. */
export type StatementRefusalReason = 'not_xlsx' | 'unknown_format' | 'no_header' | 'too_large' | 'incomplete';

export interface StatementRefusal {
  reason: StatementRefusalReason;
}
