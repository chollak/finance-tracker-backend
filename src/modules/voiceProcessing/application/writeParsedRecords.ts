import {
  ProcessedTransaction,
  DetectedTransaction,
  DetectedDebt,
  NotWrittenItem,
  NotWrittenReason,
  CapturedTransfer,
} from '../domain/processedTransaction';
import { OwnTransfers } from '../domain/ownTransfers';
import { AnalysisResult, ParsedDebt, ParsedTransaction } from '../domain/transcriptionService';
import { CreateTransactionUseCase, PreparedRecord } from '../../transaction/application/createTransaction';
import { CreateDebtUseCase } from '../../debt/application/createDebt';
import { Transaction } from '../../transaction/domain/transactionEntity';
import { DebtType } from '../../debt/domain/debtEntity';
import { DebtLimitExceededError } from '../../debt/domain/errors';
import { getLogger, LogCategory } from '../../../shared/application/logging';
import { detectPaymentHints, PaymentHints } from '../domain/paymentHints';
import { RecordSource } from '../../transaction/domain/recordSource';
import { ResolvedAccount } from '../../transaction/domain/accountResolver';
import { ResolvedCategory } from '../../transaction/domain/categoryResolver';
import { recordWordsOf } from '../domain/categoryGuess';
import { captureAssumptions } from './captureAssumptions';
import { captureMoneyOf, isOwnMovement } from './captureMoney';
import { movementEnds } from '../domain/movementEnds';
import { debtLogFields, transactionLogFields } from './captureLogFields';
import { itemClientId } from '../../transaction/domain/clientId';
import { fromMinor } from '../../../shared/domain/money/money';
import { readTextAmounts, TextAmount } from '../domain/textAmounts';
import { namesExchange } from '../domain/exchangeWords';
import { normalizeSemanticType, TransactionSemanticType } from '../../transaction/domain/transactionSemanticType';
import { conservativeKeywordPattern, REPAYMENT_KEYWORDS_PATTERN } from '../../../shared/domain/semantics/semanticKeywords';
import { AppError, ValidationError } from '../../../shared/domain/errors/AppError';
import { MAX_RECORD_AMOUNT_MINOR, noteWithinLimit } from '../../../shared/application/validation/validators';
import { MINOR_PER_MAJOR } from '../../../shared/domain/money/money';
import { isSuspiciouslyLarge } from '../domain/largeAmount';
import { CaptureNotSavedError } from '../domain/voiceErrors';
import { checkAiAnswer } from './checkAiAnswer';

/**
 * The one place a parsed phrase becomes records (#301): what the text and the voice paths both call once the phrase
 * is read — by a text fast path or by the AI. The checks of the reading against the phrase and the write itself live
 * here, so a fix to either is made once.
 */

const logger = getLogger(LogCategory.OPENAI);

/**
 * OpenAI sometimes reads a bare trailing number — an order id, a note, a phone number — as the
 * amount even though the phrase marks a different number with a currency word
 * ("кофе 1234 сум 1788405366" saved as 1 788 405 366). Only that exact misread is corrected: the
 * chosen amount has to be another number literally written in the same text, so a computed total
 * ("2 билета по 50000 сум" → 100000) is left untouched. When the text marks a single amount the
 * transaction is pulled back onto it; with several marked amounts nothing is guessed. Either way
 * the capture is flagged for review, because the parse demonstrably picked the wrong number.
 *
 * Only a number of the record's own currency is taken (#519): a record in dollars — by the answer or by «$» of the
 * phrase, as the writer reads it (FT-103) — is pulled back onto the number written in dollars, never onto the one in
 * сум. «обмен 100$ по 12500 сум» is 100 USD, not 12 500 USD; to check all the same, because an exchange written as
 * one record is not an expense the parser can tell (FT-104). Without a word of exchange, a dollar amount that is the
 * phrase's number in dollars is right whatever else it writes in сум: «подписка 10 долларов или 125000 сум» answered
 * 10 USD is not to check (#523). An exchange whose rate is written without «сум» — «100 долларов по 12800» — is to
 * check too (#541).
 */
function reconcileAmountWithCurrencyMarkedText(
  transaction: ParsedTransaction,
  text: string,
  hints: PaymentHints
): ParsedTransaction {
  const amounts = readTextAmounts(text);
  const dollars = transaction.currency === 'USD' || hints.currency === 'USD';
  const sumMarked = (amount: TextAmount) => amount.sumMarked;
  const dollarMarked = (amount: TextAmount) => amount.dollarMarked;
  const ownMarked = dollars ? dollarMarked : sumMarked;

  const own = ignoredMarkedAmounts(transaction.amount, amounts, ownMarked);
  const writtenInDollars = amounts.some(written => dollarMarked(written) && written.value === transaction.amount);
  // In dollars, a number in сум the amount is not is no amount to take — only a reason to check
  const foreignToCheck = !own && dollars && (!writtenInDollars || namesExchange(text));
  const foreign = foreignToCheck ? ignoredMarkedAmounts(transaction.amount, amounts, sumMarked) : null;
  // An exchange with its rate written bare — «курс 12800 за доллар», «100 долларов по 12800» (#541): a number of the
  // phrase that is not this amount in dollars is the rate, so the record is to check; «поменял масло 20$» is not
  const exchange = !own && !foreign && dollars && namesExchange(text)
    && amounts.some(written => !(dollarMarked(written) && written.value === transaction.amount));
  if (!own && !foreign && !exchange) {
    return transaction;
  }

  const pulledBackTo = own && own.length === 1 ? own[0] : null;
  logger.warn('Parsed amount ignored a currency-marked number in the same text', {
    markedAmounts: (own ?? foreign ?? []).length,
    corrected: pulledBackTo !== null,
    sameCurrency: own !== null,
    bareRateExchange: exchange,
  });

  return {
    ...transaction,
    amount: pulledBackTo ?? transaction.amount,
    needsReview: true,
  };
}

/**
 * The values the phrase marks with `marked` when the amount is none of them but another number the phrase writes
 * without that mark — the misread of `reconcileAmountWithCurrencyMarkedText`; null otherwise.
 */
function ignoredMarkedAmounts(
  amount: number,
  amounts: TextAmount[],
  marked: (amount: TextAmount) => boolean
): number[] | null {
  const markedAmounts = [...new Set(amounts.filter(marked).map(written => written.value))];
  if (markedAmounts.length === 0 || markedAmounts.includes(amount)) {
    return null;
  }
  const isUnmarkedNumberFromText = amounts.some(written => !marked(written) && written.value === amount);
  return isUnmarkedNumberFromText ? markedAmounts : null;
}

/**
 * Money that is handed back is a repayment, refund or reimbursement — not consumption. When the
 * parse still comes back as an ordinary expense/income, that ordinary label is the part the text
 * contradicts, so the capture is flagged for review rather than silently counted as real spending
 * or real income. A parse that already named a non-ordinary meaning (debt, reimbursement,
 * own_transfer, …) is trusted and left untouched.
 */
function flagRepaymentWording(transaction: ParsedTransaction, text: string): ParsedTransaction {
  if (transaction.needsReview === true || !REPAYMENT_KEYWORDS_PATTERN.test(text)) {
    return transaction;
  }

  const semanticType = normalizeSemanticType(transaction.semanticType, transaction.type || 'expense');
  if (semanticType !== 'expense' && semanticType !== 'income') {
    return transaction;
  }

  logger.warn('Returned-money wording parsed as an ordinary transaction', { semanticType });

  return { ...transaction, needsReview: true };
}

const LENDING_VERB_PATTERN = conservativeKeywordPattern([
  'одолжил', 'одолжила', 'дал в долг', 'дала в долг', 'даю в долг', 'lent',
]);
// "у <кого>" names where the money came from and "мне" names who received it; either one means the
// user was the borrower, whatever verb the phrase uses.
const BORROWING_MARKER_PATTERN = conservativeKeywordPattern(['у', 'мне']);

/**
 * "одолжил Азизу 300000" was being stored as `i_owe`, i.e. with the debt pointing the wrong way.
 * Only that misread is corrected: a lending verb with no borrowing marker can only mean the user
 * gave the money away. Phrases that do name a source or a receiver ("занял 200000 у Алишера",
 * "мне одолжил Азиз") no longer pin the direction on wording alone and are left to the parser.
 */
function isUnambiguousLendingPhrase(text: string): boolean {
  return LENDING_VERB_PATTERN.test(text) && !BORROWING_MARKER_PATTERN.test(text);
}

/**
 * How a record's category was set (FT-138): by the AI, or on a fast path from the label — unless the path
 * set it by the record's kind: a transfer, savings or cash withdrawal goes to «Другое», no word chose it.
 */
function categoryChosenBy(fastPath: boolean, semanticType: TransactionSemanticType): 'ai' | 'words' | 'kind' {
  if (!fastPath) return 'ai';
  return semanticType === 'expense' || semanticType === 'income' ? 'words' : 'kind';
}

/**
 * A refusal of the record itself (#299) — an amount over the limit, no visible account: a `4xx` of the create use
 * case. The same record sent again would be refused again, so it is not a failure to send again.
 */
function isRefusalOfTheRecord(error: unknown): error is AppError {
  return error instanceof AppError && error.statusCode < 500;
}

function refusalReason(error: AppError, amount: number): NotWrittenReason {
  if (!(error instanceof ValidationError)) return 'refused';
  // The account resolver's «No visible account to record into»: no account is picked on this path, so that is it
  if (error.field === 'accountId') return 'no_account';
  if (error.field !== 'amount') return 'refused';
  return amount * MINOR_PER_MAJOR > MAX_RECORD_AMOUNT_MINOR ? 'amount_too_large' : 'amount_invalid';
}

/** How the phrase names a record that was not written: its note, else its merchant, else its category. */
function nameOf(p: ParsedTransaction): string {
  return p.description?.trim() || p.merchant?.trim() || p.category || 'Другое';
}

/** What became of one parsed record: written, or refused for what it says. A failed write is thrown, not returned. */
export type RecordOutcome =
  /** `repeated`: the `clientId` was written before (FT-106) — nothing new was created by this write. */
  | { written: DetectedTransaction; repeated: boolean }
  | { refused: NotWrittenItem };

/** A record checked and resolved, to be written with its phrase, and its answer once it has an id. */
interface ReadyWrite {
  record: PreparedRecord;
  detected: (id: string) => DetectedTransaction;
}

/** A transfer between own accounts the phrase named (#763): made by `OwnTransfers`, else refused as `refusal`. */
interface TransferWrite {
  transfer: {
    fromAccountId: string;
    toAccountId: string;
    fromAccount: string;
    toAccount: string;
    amountMinor: number;
    currency: 'UZS' | 'USD';
    date: string;
    note: string | null;
    clientId?: string;
    userId: string;
  };
  refusal: NotWrittenItem;
}

type PreparedWrite = ReadyWrite | TransferWrite | { refused: NotWrittenItem };

/** What became of one record of a phrase: a transfer it named, too (#763). */
type PhraseOutcome = RecordOutcome | { transferred: CapturedTransfer };

/** Who writes and where from: the same for every record of a phrase. */
interface WriteContext {
  /** The phrase: typed, or heard in a voice. */
  text: string;
  /** The record's `originalText` when `text` is not what the person wrote (#525); `text` when absent. */
  writtenText?: string;
  /** How the phrase came — only the log line of a failed write says it. */
  input: 'text' | 'voice';
  source: RecordSource;
  userId: string;
  /** Read by a text fast path, not by the AI (FT-138). */
  fastPath: boolean;
  learned: ReadonlyMap<string, readonly string[]>;
  /** The day the phrase was said: the date of a record the parser gave none. */
  today: string;
}

/** A parsed phrase to write. */
export interface PhraseWrite extends WriteContext {
  /** The client's id for the capture (FT-106); its records get «<id>», «<id>:1», … */
  clientId?: string;
}

/** How one parsed record is written: the phrase it came from and who writes it. */
export interface RecordWrite extends WriteContext {
  hints: PaymentHints;
  /**
   * Items of the phrase, the ones named without an amount too (FT-123): with one, the words of the whole
   * phrase apply to it.
   */
  itemCount: number;
  /** This record's own id, as is. */
  clientId?: string;
  /** A transfer between own accounts the phrase names is made (#763), not refused; only a parsed phrase makes one. */
  makesTransfers?: boolean;
}

export class ParsedRecordWriter {
  constructor(
    private createTransactionUseCase: CreateTransactionUseCase,
    // Debt parsing is off (decision Д2): the parser no longer reports debts, so this stays unused
    // until the debt module is removed.
    private createDebtUseCase?: CreateDebtUseCase,
    /** Makes a transfer a phrase names (#763); without it such a phrase is refused with both account names. */
    private ownTransfers?: OwnTransfers
  ) {}

  /**
   * Everything a parsed phrase holds, written: its records checked against the phrase first, its debts, and the items
   * named without an amount handed back for the «Сколько?» question.
   */
  async writeParsed(answer: AnalysisResult, phrase: PhraseWrite): Promise<ProcessedTransaction> {
    const { text } = phrase;
    // The answer within its contract first — amounts above zero, real days up to the day of input (#300) — so the
    // checks against the phrase read what will be written
    const parsed = checkAiAnswer(answer, text, phrase.today);
    // «нал», «картой», «$» in the phrase: which account and currency (FT-103)
    const hints = detectPaymentHints(text);

    // Only a single-transaction parse is checked against the text's currency markers. In
    // multi-item text ("продукты 12000 сум и такси 30000") each number belongs to its own
    // transaction, so an unmarked amount there is expected rather than a misread.
    const reconciled = parsed.transactions.length === 1 && parsed.debts.length === 0
      ? [reconcileAmountWithCurrencyMarkedText(parsed.transactions[0], text, hints)]
      : parsed.transactions;
    // Repayment wording, on the other hand, casts doubt on the whole capture: which item of a
    // multi-item text the returned money belongs to is exactly what is unclear, so each one is
    // flagged rather than guessed at.
    const transactions = reconciled.map(transaction => flagRepaymentWording(transaction, text));

    // Debt direction is read back from the text only where the wording leaves no room for doubt,
    // and only for a single-debt parse, so a multi-debt text keeps each debt's own direction.
    const debts = parsed.debts.length === 1 && isUnambiguousLendingPhrase(text)
      ? [{ ...parsed.debts[0], debtType: 'owed_to_me' as const }]
      : parsed.debts;

    // Named without an amount: nothing is written, the bot asks «Сколько?» (FT-123). They are items of the
    // phrase all the same: «нал» in «кофе 25к, такси нал» is the taxi's, so the coffee keeps only its own words
    const withoutAmount = parsed.withoutAmount ?? [];
    const itemCount = transactions.length + withoutAmount.length;

    // One write for the whole phrase (#608): its records are in all together or none is. Refused for what they say:
    // named with the reason, the rest of the phrase is written (#299). A refused record keeps its number, so the same
    // phrase sent again names the same records
    const outcomes = await this.writeRecords(transactions.map((p, index) => ({
      p,
      write: {
        ...phrase,
        hints,
        itemCount,
        clientId: phrase.clientId ? itemClientId(phrase.clientId, index) : undefined,
        makesTransfers: true,
      },
    })));
    const transactionResults: DetectedTransaction[] = [];
    const notWritten: NotWrittenItem[] = [];
    const transfers: CapturedTransfer[] = [];
    for (const outcome of outcomes) {
      if ('refused' in outcome) notWritten.push(outcome.refused);
      else if ('transferred' in outcome) transfers.push(outcome.transferred);
      else transactionResults.push(outcome.written);
    }

    const debtResults = await this.writeDebts(debts, phrase);

    return {
      text,
      transactions: transactionResults,
      debts: debtResults,
      ...(withoutAmount.length ? { withoutAmount } : {}),
      ...(notWritten.length ? { notWritten } : {}),
      ...(transfers.length ? { transfers } : {}),
    };
  }

  /**
   * One parsed record written: the money, account and category resolved, and what was assumed. A record refused for
   * what it says comes back named with the reason; a write that failed is a `CaptureNotSavedError` (#299) — it used to
   * be dropped with a line in the log, and the answer was «не нашёл операцию».
   */
  async writeRecord(p: ParsedTransaction, write: RecordWrite): Promise<RecordOutcome> {
    const [outcome] = await this.writeRecords([{ p, write: { ...write, makesTransfers: false } }]);
    // Without `makesTransfers` a transfer is refused, never made
    if ('transferred' in outcome) throw new Error('A single record made a transfer');
    return outcome;
  }

  /**
   * Records of one phrase written together (#608): each is checked and resolved first, then the ones to write go in
   * one statement — all of them are in, or none is. So nothing is ever taken back: a failure before the write leaves
   * nothing written, and so does a failure of the write. Any such failure is a `CaptureNotSavedError` (#299); a refusal
   * of a record for what it says is its outcome.
   */
  private async writeRecords(items: Array<{ p: ParsedTransaction; write: RecordWrite }>): Promise<PhraseOutcome[]> {
    const prepared: PreparedWrite[] = [];
    for (const { p, write } of items) {
      prepared.push(await this.prepareRecord(p, write));
    }

    const toWrite = prepared.filter((item): item is ReadyWrite => 'record' in item && !item.record.repeat);
    const created = toWrite.length > 0 ? await this.createTransactionUseCase.createPrepared(toWrite.map(item => item.record.transaction)) : null;
    if (created && !created.success) {
      const [first] = items;
      // Counts only, never what the records say (#269)
      logger.error(`Failed to create transaction from ${first.write.input} input`, created.error, {
        records: toWrite.length,
        userId: first.write.userId,
      });
      throw new CaptureNotSavedError();
    }

    const createdOf = new Map(toWrite.map((item, index) => [item, created!.data[index]]));
    // A transfer is named by a phrase of one item (`prepareRecord`), so it is never written next to records
    const transferred = new Map<TransferWrite, PhraseOutcome>();
    for (const item of prepared) {
      if ('transfer' in item) transferred.set(item, await this.makeTransfer(item, items[0].write.input));
    }
    return prepared.map(item => {
      if ('refused' in item) return item;
      if ('transfer' in item) return transferred.get(item)!;
      const repeat = item.record.repeat;
      if (repeat) return { written: item.detected(repeat.id!), repeated: true };
      const record = createdOf.get(item)!;
      return { written: item.detected(record.id), repeated: record.repeat !== undefined };
    });
  }

  /** The transfer made, or refused with both names when the accounts do not allow it; a failure to store is thrown. */
  private async makeTransfer(item: TransferWrite, input: 'text' | 'voice'): Promise<PhraseOutcome> {
    const { transfer } = item;
    let made;
    try {
      made = await this.ownTransfers!.transfer({
        userId: transfer.userId,
        fromAccountId: transfer.fromAccountId,
        toAccountId: transfer.toAccountId,
        amountMinor: transfer.amountMinor,
        date: transfer.date,
        note: transfer.note,
        ...(transfer.clientId ? { clientId: transfer.clientId } : {}),
      });
    } catch (error) {
      logger.error(`Failed to make a transfer from ${input} input`, error as Error, { userId: transfer.userId });
      throw new CaptureNotSavedError();
    }
    if ('refused' in made) return { refused: item.refusal };
    return {
      transferred: {
        id: made.id,
        fromAccount: transfer.fromAccount,
        toAccount: transfer.toAccount,
        amountMinor: transfer.amountMinor,
        currency: transfer.currency,
        date: transfer.date,
        ...(made.repeated ? { repeated: true } : {}),
      },
    };
  }

  /**
   * Where moved money left and went, by the accounts the phrase names (`movementEnds`): `transfer` when both are the
   * user's visible accounts in the record's currency and differ; else `from`, the id of the account it left, when the
   * phrase names one. «снял» goes to a cash account without naming it. An account counts only when named or of the
   * named kind — never the default one standing in for words that name none.
   */
  private async ownMovement(
    text: string,
    userId: string,
    currency: 'UZS' | 'USD',
    semanticType: TransactionSemanticType
  ): Promise<{ transfer?: { fromAccountId: string; toAccountId: string; fromAccount: string; toAccount: string }; from?: string }> {
    const ends = movementEnds(text);
    const named = async (words: string | undefined, kind?: 'cash' | 'card') => {
      if (!words && !kind) return null;
      const account = await this.createTransactionUseCase.resolveAccount({
        userId,
        text: words,
        kind: words ? detectPaymentHints(words).kind ?? kind : kind,
        currency,
      });
      // By kind only when the words are just that word: «на карту» is the user's card, «на карту мамы» is not
      const byKind = account?.matchedBy === 'kind' && (!words || !/\s/.test(words.trim()));
      return account && account.currency === currency && (account.matchedBy === 'name' || byKind) ? account : null;
    };
    const from = await named(ends.from);
    const to = await named(ends.to, semanticType === 'cash_withdrawal' ? 'cash' : undefined);
    const left = from ?? (to ? await this.createTransactionUseCase.resolveAccount({ userId, currency }) : null);
    if (to && left && left.id !== to.id && left.currency === to.currency) {
      return { transfer: { fromAccountId: left.id, toAccountId: to.id, fromAccount: left.name, toAccount: to.name } };
    }
    return from ? { from: from.id } : {};
  }

  /**
   * One parsed record checked and resolved, not written: its outcome when refused for what it says, else what to write
   * and how to answer once it has an id. A failure of a lookup is a `CaptureNotSavedError`, logged with the record's
   * shape.
   */
  private async prepareRecord(p: ParsedTransaction, write: RecordWrite): Promise<PreparedWrite> {
    const { text, hints, userId } = write;
    try {
      const type = p.type || 'expense';
      const semanticType = normalizeSemanticType(p.semanticType, type);
      const needsReview = p.needsReview === true;
      const money = captureMoneyOf(p, text, hints, write.itemCount, semanticType);
      const { currency } = money;
      const transaction: Transaction = {
        date: p.date || write.today,
        category: p.category || 'Другое',
        // No note from the parser: the phrase, or what was heard. Within the limit of an edit: a record with a longer
        // note could not be edited (#299) — a voice is heard up to 2000 characters (#310)
        description: noteWithinLimit(p.description || text),
        amount: money.amount,
        currency,
        source: write.source,
        ...(write.clientId ? { clientId: write.clientId } : {}),
        type,
        semanticType,
        needsReview,
        userId,
        merchant: p.merchant,
        confidence: p.confidence,
        originalText: write.writtenText ?? text,
        originalParsing: {
          amount: money.amount,
          category: p.category || 'Другое',
          type,
          semanticType,
          needsReview,
          merchant: p.merchant,
          confidence: p.confidence,
        },
      };

      // Own money moved (QA 2026-12-07): between two of the user's accounts it is a transfer, not a record — refused
      // with both names; from one account to money not tracked here, the record goes on the account it left
      if (isOwnMovement(semanticType) && write.itemCount === 1 && type === 'expense') {
        const movement = await this.ownMovement(text, userId, currency, semanticType);
        if (movement.transfer) {
          logger.info(`A ${write.input} input named a transfer between own accounts`, { semanticType, userId });
          const { fromAccountId, toAccountId, fromAccount, toAccount } = movement.transfer;
          const refusal: NotWrittenItem = { description: nameOf(p), reason: 'own_transfer', fromAccount, toAccount };
          const amountMinor = Math.round(money.amount * MINOR_PER_MAJOR);
          if (!this.ownTransfers || !write.makesTransfers || amountMinor < 1 || amountMinor > MAX_RECORD_AMOUNT_MINOR) {
            return { refused: refusal };
          }
          return {
            transfer: {
              userId, fromAccountId, toAccountId, fromAccount, toAccount, amountMinor, currency,
              date: transaction.date,
              // The transfer's note: what the parser named it, never the whole phrase
              note: p.description?.trim().slice(0, 200) || null,
              ...(write.clientId ? { clientId: write.clientId } : {}),
            },
            refusal,
          };
        }
        if (movement.from) transaction.accountId = movement.from;
      }

      // The category is chosen automatically, so never a hidden one (FT-099), and the account is read
      // from the wording (FT-103). Moving money is not paid «налом»: no kind hint for it.
      let account: ResolvedAccount | undefined;
      let category: ResolvedCategory | undefined;
      const prepared = await this.createTransactionUseCase.prepare(transaction, {
        visibleCategoriesOnly: true,
        accountHint: { text: money.accountText, kind: money.kind, createMissing: true },
        allowCurrencyMismatch: true,
        onResolved: resolved => {
          account = resolved.account;
          category = resolved.category;
          // «кофе 25000000» is most likely «кофе 25000» (#305): written, but to be checked, whoever sent the phrase —
          // the rule needs the category's starter key, known only here, before the record is stored. The bot asks
          // «сумма верная?» on top of it and takes the flag off with the answer. `originalParsing` keeps what the
          // parse itself said, and `largeAmount` that the rule alone put the flag (#448): one the parse or the
          // account had put already (no visible account in сум) is not the answer's to take off.
          const large = isSuspiciouslyLarge({
            type,
            currency,
            amountMinor: transaction.amountMinor ?? Math.round(money.amount * MINOR_PER_MAJOR),
            presetKey: category?.presetKey,
          });
          if (large && transaction.needsReview !== true) {
            transaction.needsReview = true;
            transaction.originalParsing = { ...transaction.originalParsing!, largeAmount: true };
          }
        },
      });
      if (!prepared.success) {
        if (!isRefusalOfTheRecord(prepared.error)) throw prepared.error;
        const reason = refusalReason(prepared.error, money.amount);
        // The reason and the field, not the refusal's words: a message may name a category or an account (#269)
        logger.warn(`A record of a ${write.input} input was refused`, {
          reason,
          code: prepared.error.code,
          ...(prepared.error instanceof ValidationError && prepared.error.field ? { field: prepared.error.field } : {}),
          transaction: transactionLogFields(p),
          userId,
        });
        return { refused: { description: nameOf(p), reason, ...(reason === 'no_account' ? { currency } : {}) } };
      }
      const detected = (id: string): DetectedTransaction => ({
        id,
        amount: transaction.amountMinor !== undefined ? fromMinor(transaction.amountMinor) : transaction.amount,
        amountMinor: transaction.amountMinor,
        currency: transaction.currency,
        accountId: transaction.accountId,
        accountName: account?.name,
        assumptions: captureAssumptions({
          text,
          amount: transaction.amount,
          category: {
            name: transaction.category,
            type: transaction.type,
            presetKey: category?.presetKey ?? null,
            chosenBy: categoryChosenBy(write.fastPath, semanticType),
            words: recordWordsOf(text, p, write.itemCount),
            learnedWords: category?.presetKey ? write.learned.get(category.presetKey) : undefined,
          },
          account,
          currency,
        }),
        category: transaction.category,
        categoryId: transaction.categoryId,
        type: transaction.type,
        semanticType: transaction.semanticType,
        needsReview: transaction.needsReview,
        date: transaction.date,
        merchant: transaction.merchant,
        confidence: transaction.confidence,
        description: transaction.description,
      });
      return { record: prepared.data, detected };
    } catch (error) {
      logger.error(`Failed to create transaction from ${write.input} input`, error as Error, {
        transaction: transactionLogFields(p),
        userId,
      });
      throw new CaptureNotSavedError();
    }
  }

  /** The phrase's debts, if the debt module is there. Until #266: the parser reports none (decision Д2). */
  private async writeDebts(debts: ParsedDebt[], phrase: WriteContext): Promise<DetectedDebt[]> {
    const debtResults: DetectedDebt[] = [];
    if (!this.createDebtUseCase) return debtResults;

    for (const d of debts) {
      try {
        const debtType = d.debtType === 'i_owe' ? DebtType.I_OWE : DebtType.OWED_TO_ME;

        const result = await this.createDebtUseCase.execute({
          userId: phrase.userId,
          type: debtType,
          personName: d.personName,
          amount: d.amount,
          description: d.description || noteWithinLimit(phrase.text),
          dueDate: d.dueDate || undefined,
          moneyTransferred: d.moneyTransferred,
        });

        if (result.success) {
          debtResults.push({
            id: result.data.id!,
            debtType: d.debtType,
            personName: d.personName,
            amount: d.amount,
            dueDate: d.dueDate,
            description: d.description,
            confidence: d.confidence,
            // Only report a real linked transaction id when the debt result provides one.
            linkedTransactionId: result.data.relatedTransactionId,
          });
        } else {
          // Re-throw DebtLimitExceededError to show user-friendly message
          if (result.error instanceof DebtLimitExceededError) {
            throw result.error;
          }
          logger.error('Failed to create debt', null, { error: result.error.message });
        }
      } catch (error) {
        // Re-throw DebtLimitExceededError to show user-friendly message
        if (error instanceof DebtLimitExceededError) {
          throw error;
        }
        logger.error(`Failed to create debt from ${phrase.input} input`, error as Error, {
          debt: debtLogFields(d),
          userId: phrase.userId,
        });
      }
    }

    return debtResults;
  }
}
