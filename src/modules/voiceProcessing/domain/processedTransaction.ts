import { TransactionSemanticType } from '../../transaction/domain/transactionSemanticType';

/**
 * What the parse took for granted (FT-103), so the bot and the screens can show it and ask:
 * «"45" понял как 45 000 сум», «Записал в «Покупки» — верно?», the account it chose, dollars
 * parked on a сум account because there is no dollar account.
 */
export type CaptureAssumption =
  | { kind: 'thousands'; written: string; amount: number }
  | { kind: 'category'; name: string }
  | { kind: 'account'; name: string; reason: 'hint' | 'default' }
  | { kind: 'currency'; currency: 'USD'; reason: 'no_usd_account' };

export interface DetectedTransaction {
  id: string;
  /** In the record's currency, major units (сум or dollars). */
  amount: number;
  amountMinor?: number;
  currency?: 'UZS' | 'USD';
  accountId?: string;
  accountName?: string;
  assumptions?: CaptureAssumption[];
  /** The current name of the record's category. */
  category: string;
  /** The user's category the record went to (FT-099), so a screen can show and change it by id (FT-114). */
  categoryId?: string;
  type: 'income' | 'expense';
  semanticType?: TransactionSemanticType;
  needsReview?: boolean;
  date: string;
  merchant?: string;
  confidence?: number;
  description?: string;
}

export interface DetectedDebt {
  id: string;
  debtType: 'i_owe' | 'owed_to_me';
  personName: string;
  amount: number;
  dueDate?: string | null;
  description?: string;
  confidence?: number;
  linkedTransactionId?: string;
}

/**
 * Something the phrase names without an amount: «такси» in «кофе 25к, такси, обед 45» (FT-123). Nothing is
 * written for it; the bot asks «Сколько?» and writes it with the amount of the answer
 * (`ProcessTextInputUseCase.executeWithAmount`).
 */
export interface ItemWithoutAmount {
  /** As the phrase names it: «такси». */
  description: string;
  /** The category the parser chose, by name; resolved like any record's when it is written. */
  category: string;
  type: 'income' | 'expense';
  semanticType?: TransactionSemanticType;
  /**
   * YYYY-MM-DD: the day the phrase names, else the day it was said (FT-182). Kept under the bot's question, so the
   * answer to «Сколько?» the next morning still writes the phrase's day. Absent only on an item asked before FT-182:
   * the answer's day then.
   */
  date?: string;
  /** «нал», «картой» said of this item. */
  paymentKind?: 'cash' | 'card';
  merchant?: string;
  /** The AI's date for it was no real day up to the day of input (#300): its record is written to check. */
  needsReview?: true;
}

/**
 * Why a record the phrase names was not written (#299). Refused for what it says — sending it again would not help:
 * `amount_too_large` — over 1 000 000 000, `amount_invalid` — not a number above zero, `no_account` — the user has no
 * visible account in the record's `currency`, `refused` — any other refusal of the record itself. A write that fails
 * is no reason here: a phrase is written by one statement (#608), whole or not at all, and the failure is an error.
 */
/** `own_transfer`: money moved between two of the user's accounts — a transfer, made in Kapelka, not a record. */
export type NotWrittenReason = 'amount_too_large' | 'amount_invalid' | 'no_account' | 'refused' | 'own_transfer';

/**
 * A record of the phrase that was not written (#299), named with the reason; the other records of the phrase are
 * written.
 */
export interface NotWrittenItem {
  /** As the phrase names it: «машина». */
  description: string;
  reason: NotWrittenReason;
  /** With `no_account`: the currency no visible account has. */
  currency?: 'UZS' | 'USD';
  /** With `own_transfer`: the two accounts, by name, so the answer can say «Карта → Наличные». */
  fromAccount?: string;
  toAccount?: string;
}

/**
 * A transfer between two of the user's accounts that a phrase named (#763): made as a move, not a record — both
 * balances change, «Всего» does not. «Отменить» deletes it by `id`.
 */
export interface CapturedTransfer {
  /** The move's id. */
  id: string;
  /** The accounts by name: «Карта → Наличные». */
  fromAccount: string;
  toAccount: string;
  amountMinor: number;
  currency: 'UZS' | 'USD';
  /** YYYY-MM-DD. */
  date: string;
  /** Made by an earlier send of the same capture (FT-106): nothing new was made. */
  repeated?: boolean;
}

export interface ProcessedTransaction {
  text: string;
  transactions: DetectedTransaction[];
  debts: DetectedDebt[];
  /** Named without an amount, so not written (FT-123). */
  withoutAmount?: ItemWithoutAmount[];
  /** Refused for what they say, so not written (#299); absent when there are none. */
  notWritten?: NotWrittenItem[];
  /** Transfers between own accounts the phrase named (#763); absent when there are none. */
  transfers?: CapturedTransfer[];
}
