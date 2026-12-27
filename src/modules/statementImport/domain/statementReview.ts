import { RecordSource } from '../../transaction/domain/recordSource';
import { StatementOperation } from './statementOperation';

/**
 * The review of a statement (#625): the operations of one or more parsed files, each put into one group — already in
 * Kapelka, new, a move between the user's accounts, a question, or left out. Nothing is written; the commit (#626)
 * takes what the user accepted.
 */

/** Which Kapelka account the user picked for a card of the statement. */
export interface CardAccount {
  cardLast4: string;
  accountId: string;
}

export interface StatementReviewRequest {
  operations: StatementOperation[];
  cards: CardAccount[];
}

/** How an operation was found in Kapelka: by the time of the record, by its day only, or by an earlier load of the statement. */
export type MatchedBy = 'time' | 'day' | 'external_id';

export interface AlreadyItem {
  operation: StatementOperation;
  accountId: string | null;
  match: {
    /** A record (expense or income) or a move between accounts. */
    kind: 'record' | 'move';
    id: string;
    /** Where the record came from (Apple Pay, the bot…); null for a move or a record written before FT-103. */
    source: RecordSource | null;
    by: MatchedBy;
  };
}

/**
 * The category guessed for an operation: by what a correction taught about this merchant (FT-184), by the user's own
 * records at the same merchant, or by the kind of the row (cashback, interest, a refund). `sure: false` is the «?» of
 * the screen.
 */
export interface CategoryGuess {
  id: string;
  name: string;
  color: string;
  by: 'lesson' | 'history' | 'words' | 'kind';
  sure: boolean;
}

export interface NewItem {
  operation: StatementOperation;
  accountId: string;
  type: 'expense' | 'income';
  category: CategoryGuess;
}

/**
 * A move between two of the user's accounts: `pair` — a debit of one card and a credit of another for the same amount
 * within minutes; `cash_withdrawal` — card → the cash account; `deposit` — between the card and the deposit account.
 */
export type TransferReason = 'pair' | 'cash_withdrawal' | 'deposit';

export interface TransferItem {
  /** The debit first; a pair has both rows, a withdrawal or a deposit transfer one. */
  operations: StatementOperation[];
  fromAccountId: string;
  toAccountId: string;
  amountMinor: number;
  currency: string;
  /** The moment of the first row. */
  occurredAt: string;
  reason: TransferReason;
}

/**
 * Why the user is asked:
 * - `card_transfer` — a transfer by card number: a spending (income) or a move of the user's own money;
 * - `no_category` — a purchase whose category could not be guessed;
 * - `no_account` — the card has no account picked (or the row names no card);
 * - `no_counterpart` — a move whose other account is not known (an own transfer without its pair, no cash or deposit
 *   account, or more than one);
 * - `currency` — the card's account is in another currency than the row;
 * - `unknown_kind` — a row the parser could not name, or a kind that does not fit its direction;
 * - `maybe_bank_copy` — a Payme row of a card with its bank statement loaded, dated within the statement's days or a few
 *   days around them, with no bank row of its own: the posting of a purchase the statement does not hold, or a purchase
 *   of its own; or a row of the night that may be the posting of a purchase an earlier load wrote, dated before the
 *   statement begins (#990).
 */
export type AskReason =
  | 'card_transfer' | 'no_category' | 'no_account' | 'no_counterpart' | 'currency' | 'unknown_kind' | 'maybe_bank_copy';

export interface AskItem {
  operation: StatementOperation;
  accountId: string | null;
  reason: AskReason;
  /** A category to start the question with, when one could be guessed. */
  category: CategoryGuess | null;
}

/**
 * Why an operation is left out:
 * - `pending` — «Ожидается»: not posted, the amount may still change; the next statement has it posted, by the same id;
 * - `not_completed` — declined, cancelled, refunded: the money may not have moved (`statusLabel` says what);
 * - `bank_statement_copy` — a Payme row repeating a row of the card's bank statement (same direction and amount, the
 *   bank row up to a few days earlier): Payme dates it by its posting rather than the purchase;
 * - `duplicate` — the same operation (`externalId`) sent twice: the same file loaded twice;
 * - `foreign_amount` — a Payme purchase abroad whose amount is in the money of the purchase, not in сум (#972).
 */
export type SkipReason = 'pending' | 'not_completed' | 'bank_statement_copy' | 'duplicate' | 'foreign_amount';

export interface SkipItem {
  operation: StatementOperation;
  reason: SkipReason;
}

/** Operations of a group and their sums, in minor units of сум: what the screen's group headings say. */
export interface GroupSummary {
  count: number;
  debitMinor: number;
  creditMinor: number;
}

export interface StatementReview {
  already: AlreadyItem[];
  new: NewItem[];
  transfer: TransferItem[];
  ask: AskItem[];
  skip: SkipItem[];
  summary: {
    operations: number;
    /** The first and the last day of the operations, YYYY-MM-DD; null without operations. */
    from: string | null;
    to: string | null;
    /**
     * `count` and the sums are of the records and moves found, not of rows (#636): a bank row and its Payme copy, or
     * both rows of a pair of own cards, find one and count once; a move counts in `debitMinor` when a debit found it, as
     * the transfers do. `rows` — the rows of the group.
     */
    already: GroupSummary & { rows: number; sources: RecordSource[] };
    new: GroupSummary;
    /** `count` is of moves, not rows: a pair is one. */
    transfer: GroupSummary;
    ask: GroupSummary;
    skip: GroupSummary;
  };
}
