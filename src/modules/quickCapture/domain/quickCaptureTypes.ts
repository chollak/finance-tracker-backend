import { TransactionSemanticType } from '../../transaction/domain/transactionSemanticType';
import { Transaction } from '../../transaction/domain/transactionEntity';
import { CaptureAssumption, CapturedTransfer, ItemWithoutAmount, NotWrittenItem } from '../../voiceProcessing/domain/processedTransaction';
import { RecordCurrency, RecordSource } from '../../transaction/domain/recordSource';
import { AssistantOutcome } from '../../transaction/domain/assistantCommand';
import { Result } from '../../../shared/domain/types/Result';
import { PaymentPendingReason } from './paymentCapture';

/**
 * Quick Capture is the shared application boundary every client (Telegram, Mini App,
 * iPhone Shortcut) goes through. These types are the API contract; keep them free of
 * transport/persistence concerns so all three clients can depend on them.
 */

export const CAPTURE_SOURCES = ['telegram', 'miniapp', 'ios_shortcut'] as const;

export type CaptureSource = typeof CAPTURE_SOURCES[number];

export function isCaptureSource(value: unknown): value is CaptureSource {
  return typeof value === 'string' && (CAPTURE_SOURCES as readonly string[]).includes(value);
}

/**
 * `draft` is intentionally absent: there is no parse-without-save path today, and a
 * status the code cannot produce would be a lie in the contract.
 */
export type QuickCaptureStatus = 'saved' | 'needs_review' | 'no_transaction';

export interface QuickCaptureRequest {
  text: string;
  userId: string;
  /** Echoed back for client-side routing and stored on every record (FT-103); `miniapp` when absent. */
  source?: CaptureSource;
  /**
   * The client's id for this capture (FT-106). A repeat returns the records the first request created —
   * deleted ones with `deletedAt` — without parsing the text again.
   */
  clientId?: string;
  /**
   * When the phrase was typed on the phone (FT-175): it is dated by that day, not by the day it arrived — «вчера» is the
   * day before it. Within `CAPTURED_AT_LIMITS` of the server's clock; a repeat of a `clientId` answers whatever it is.
   */
  capturedAt?: Date;
  /**
   * The day of input, YYYY-MM-DD on the user's calendar, counted by a clock the server trusts more than its own: the
   * bot's, from the time Telegram says the message was sent (FT-182). Taken as is, without the limits of `capturedAt`;
   * the HTTP route never sets it. `capturedAt` wins when both are given.
   */
  inputDay?: string;
}

/**
 * A card payment the iOS app sends ready (FT-176, docs/QUICK_CAPTURE_API.md «Payments»): written as it came, only its
 * category is chosen — by the merchant.
 */
export interface PaymentCaptureRequest {
  userId: string;
  userName?: string;
  /** Exactly as it came, in minor units of `currency` (100 per сум or dollar). */
  amountMinor: number;
  currency: RecordCurrency;
  /** As Wallet names it: «KORZINKA 24». The category is chosen by it. */
  merchant?: string;
  /** The Kapelka account the phone maps the payment's card to, by name; without one the default awaits review. */
  accountName?: string;
  /** Required: the phone's queue repeats a payment until it gets an answer. */
  clientId: string;
  /** When the payment was made, by the phone; the record is dated by its day (FT-175). */
  capturedAt?: Date;
  /**
   * The phone chose the amount, not Wallet: a transit tap Wallet gave no amount for, written with the fare from the
   * app's settings. The record awaits review («Проверить»).
   */
  needsReview?: boolean;
  /**
   * There is no amount to write (#986): the record is written with 0, awaits review and says why. `amountMinor` is 0 and
   * `currency` is `UZS` then.
   */
  pendingReason?: PaymentPendingReason;
  /** For `foreign_currency`: the amount as Wallet gave it, «12,50 EUR», for the note. */
  walletAmount?: string;
}

/** How long the strings of a ready record may be: the ids the phone takes from its copy, the note, the merchant. */
export const READY_RECORD_LIMITS = { id: 64, note: 200, merchant: 200 } as const;

/**
 * A record the iOS app sends ready (#655): a quick chip of a frequent expense, «Повторить» (#663). Every field is the
 * user's own choice from the copy on the phone, so it is written exactly as it came — no parser, no category guess.
 */
export interface ReadyRecordCaptureRequest {
  userId: string;
  userName?: string;
  /** In minor units of `currency` (100 per сум or dollar); сумы whole. */
  amountMinor: number;
  currency: RecordCurrency;
  type: 'expense' | 'income';
  /** The user's category of that type, hidden ones too: it was chosen, not guessed. */
  categoryId: string;
  /** May be empty. */
  note: string;
  /** The merchant of the record «Повторить» repeats (#663): «KORZINKA 24» of an Apple Pay payment. */
  merchant?: string;
  /** None: the default account of the currency. */
  accountId?: string;
  /** Required: the phone's queue repeats the record until it gets an answer. */
  clientId: string;
  /** When it was tapped, by the phone; the record is dated by its day (FT-175). */
  capturedAt?: Date;
  /**
   * `YYYY-MM-DD`: the day the record is for, over `capturedAt` — a part of a record split on the phone keeps the
   * record's day (#720), however long ago it was.
   */
  date?: string;
}

/** Port to the transaction module: the records a capture with this client id created (FT-106). */
export interface CaptureReplay {
  findByClientId(userId: string, clientId: string): Promise<Transaction[]>;
}

/** What a phrase named and did not write (#440): refused for what it says (#299) and named without an amount (FT-123). */
export interface CaptureLeftovers {
  notWritten: CapturedNotWritten[];
  withoutAmount: CapturedWithoutAmount[];
}

/**
 * Keeps a phrase's leftovers by its client id (#440), so a repeat after a lost answer names them as the first answer
 * did. A phrase written whole has nothing kept.
 */
export interface CaptureLeftoversStore {
  /** `null` when nothing is kept, or what is kept cannot be read. */
  find(userId: string, clientId: string): Promise<CaptureLeftovers | null>;
  save(userId: string, clientId: string, leftovers: CaptureLeftovers): Promise<void>;
  /** Removes what was kept before `before`; returns how many phrases. */
  purgeOlderThan(before: Date): Promise<number>;
}

export interface CapturedTransaction {
  id: string;
  /** In the record's currency, major units. Additive fields below (FT-103) leave the contract intact. */
  amount: number;
  /** The same amount in integer minor units (FT-097), for screens that compute in them (FT-114). */
  amountMinor?: number;
  currency?: 'UZS' | 'USD';
  accountId?: string;
  accountName?: string;
  /** What the parse assumed: «45» as 45 000, a guessed category, the account, dollars without a dollar account. */
  assumptions?: CaptureAssumption[];
  type: 'income' | 'expense';
  semanticType: TransactionSemanticType;
  /** The current name of the record's category. */
  category: string;
  /** The user's category the record went to (FT-099): the review screen shows and changes it by id (FT-114). */
  categoryId?: string;
  description?: string;
  merchant?: string;
  date: string;
  confidence?: number;
  needsReview: boolean;
  /** Mirrors `countsAsRealExpense()` so clients never have to re-derive transfer/savings semantics. */
  countsAsRealExpense: boolean;
  /** Only on a repeated capture whose record was deleted since (FT-106). */
  deletedAt?: string;
}

/** Named without an amount, so not written (FT-123): «такси» in «кофе 25к, такси». */
export type CapturedWithoutAmount = ItemWithoutAmount;

/** Refused for what it says, so not written (#299): «машина» in «кофе 25к, машина 1.2 млрд», with the reason. */
export type CapturedNotWritten = NotWrittenItem;

/**
 * The answer to «Сколько?» for an item named without an amount (FT-123): the item is written with the
 * answer's amount through the same pipeline as a phrase.
 */
export interface AmountAnswerRequest {
  item: CapturedWithoutAmount;
  answer: {
    /** As written: «18к нал». */
    text: string;
    /** The answer as the capture path is to read it, when not as written (#525). */
    readAs?: string;
    /** Major units of `currency`, «45» already read as 45 000. */
    amount: number;
    currency: 'UZS' | 'USD';
    kind?: 'cash' | 'card';
  };
  userId: string;
  source?: CaptureSource;
  /** The client's id for the answer (FT-167): the bot's answer sent again after a restart writes nothing. */
  clientId?: string;
}

export type CaptureAckAction = 'edit' | 'delete' | 'review';

export interface CaptureAck {
  title: string;
  summary: string;
  details?: string;
  actions: CaptureAckAction[];
}

export type CaptureReviewReason = 'transaction_needs_review';

export interface CaptureReview {
  reasons: CaptureReviewReason[];
}

/** The assistant's reply to a phrase that is a command over past records (#896): its text and what it offers. */
export interface CaptureAssistantReply extends AssistantOutcome {
  answer: string;
}

/**
 * The assistant, as capture asks it (#896): the reply when the phrase is a command over past records, null when it
 * is a record to write.
 */
export interface CaptureCommands {
  command(input: { userId: string; text: string }): Promise<Result<CaptureAssistantReply | null>>;
}

export interface QuickCaptureResult {
  status: QuickCaptureStatus;
  /** The trimmed phrase; for a payment its merchant, '' without one. */
  text: string;
  /**
   * A phrase's source as sent. A payment's is `apple_pay` (FT-176) — a phrase cannot claim it, it is not a
   * `CaptureSource`; on a repeat of a payment, the source of the record found by its `clientId`.
   */
  source?: RecordSource;
  transactions: CapturedTransaction[];
  /**
   * Always empty: a phrase writes no debts (decision Д2, #266). Kept only so a Mini App bundle from before #266, still
   * open on a phone, does not fail on `debts.length`; to be dropped once such bundles are gone.
   */
  debts: [];
  ack: CaptureAck;
  review: CaptureReview;
  /** True when this answers a repeated `clientId` (FT-106): nothing new was written. */
  repeated?: boolean;
  /** Named without an amount, so nothing was written for them (FT-123); absent when there are none. Kept for a repeat (#440). */
  withoutAmount?: CapturedWithoutAmount[];
  /**
   * Records the phrase names that were refused for what they say (#299) — an amount over 1 000 000 000 — so nothing
   * was written for them and sending the phrase again would not help; `ack` names them too. Absent when there are
   * none. A repeat names the same: they are kept by the `clientId` (#440).
   */
  notWritten?: CapturedNotWritten[];
  /**
   * Transfers between the user's own accounts the phrase named (#763): «перевёл 200к с карты на наличные». Moves, not
   * records — both balances change, «Всего» does not. Absent when there are none. A repeat of the `clientId` returns
   * the same transfer with `repeated`.
   */
  transfers?: CapturedTransfer[];
  /**
   * The phrase was a command over past records (#896) — «удали вчерашнее такси», «поправь на 35»: nothing was written,
   * the assistant answered. Its `ack.title` is the same answer, for a client that does not read this field yet.
   */
  assistant?: CaptureAssistantReply;
}

export type { CapturedTransfer };
