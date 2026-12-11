import { PaymentHistory } from '../domain/paymentHistory';
import { merchantKey } from '../domain/lessonWords';
import { shopOfLabel } from '../domain/phraseMerchant';
import { ProcessedTransaction, DetectedTransaction, ItemWithoutAmount, NotWrittenItem } from '../domain/processedTransaction';
import { TranscriptionService } from '../domain/transcriptionService';
import { CreateTransactionUseCase } from '../../transaction/application/createTransaction';
import { errorFields, getLogger, LogCategory } from '../../../shared/application/logging';
import { UserCategorySource } from '../domain/categoryPrompt';
import { detectPaymentHints, stripPaymentWords } from '../domain/paymentHints';
import { RecordSource } from '../../transaction/domain/recordSource';
import { categoryNamedBy, LearnedCategoryWords, MerchantRuleSource } from '../domain/categoryGuess';
import { todayDateOnly } from '../../../shared/domain/dates/dateOnly';
import { phraseDayOf } from '../domain/phraseDay';
import {
  CURRENCY_WORDS_PATTERN,
  MAGNITUDE_DECIMAL_POINT_PATTERN,
  parseSingleAmount,
  THOUSANDS_POINT_PATTERN,
} from '../domain/textAmounts';
import { TransactionSemanticType } from '../../transaction/domain/transactionSemanticType';
import { AnalysisResult, ParsedTransaction } from '../domain/transcriptionService';
import { ParsedRecordWriter } from './writeParsedRecords';
import { OwnTransfers } from '../domain/ownTransfers';
import { analysisContextFor, learnedWordsFor, recordCategoriesFor, tentativeWordsFor } from './captureSources';
import {
  conservativeKeywordPattern,
  DEBT_KEYWORDS_PATTERN,
  REPAYMENT_KEYWORDS_PATTERN,
  SAVING_DEPOSIT_KEYWORDS_PATTERN,
  INCOME_KEYWORDS_PATTERN,
  isObviousCashWithdrawal,
  isObviousOwnTransfer,
  mentionsCashWithdrawal,
} from '../../../shared/domain/semantics/semanticKeywords';

const logger = getLogger(LogCategory.OPENAI);

const COMPLEX_TEXT_MARKERS_PATTERN = /[.!?;]/;
const COMPLEX_TEXT_WORDS_PATTERN = conservativeKeywordPattern([
  'и', 'and', 'за', 'по', 'купил\\p{L}*', 'взял\\p{L}*', 'всех', 'компани\\p{L}*', 'поровну', 'скинул\\p{L}*', 'split',
]);

function isComplexText(normalizedText: string): boolean {
  const withoutNumberPoints = normalizedText.replace(MAGNITUDE_DECIMAL_POINT_PATTERN, '$1$2').replace(THOUSANDS_POINT_PATTERN, '');
  return COMPLEX_TEXT_MARKERS_PATTERN.test(withoutNumberPoints)
    || COMPLEX_TEXT_WORDS_PATTERN.test(normalizedText)
    || DEBT_KEYWORDS_PATTERN.test(normalizedText)
    // "мне вернули 100000" reads to the simple parser as the label "мне вернули" plus an amount,
    // so without this it silently became a real expense. Returned money is never a fast path.
    || REPAYMENT_KEYWORDS_PATTERN.test(normalizedText);
}

/**
 * Conservative fast path for obvious single-amount phrases whose semantic meaning
 * (transfer/savings/cash withdrawal/income) is unambiguous, so OpenAI is only used
 * for genuinely ambiguous or multi-item text. The record is of `date`.
 */
function parseObviousSemanticTransaction(text: string, date: string): AnalysisResult | null {
  const normalizedText = text.trim().replace(/\s+/g, ' ');

  if (isComplexText(normalizedText)) {
    return null;
  }

  const parsedAmount = parseSingleAmount(normalizedText);
  if (!parsedAmount) {
    return null;
  }

  const { amount } = parsedAmount;
  const trailingAfterAmount = parsedAmount.textAfter.replace(CURRENCY_WORDS_PATTERN, ' ').trim();
  const leadingBeforeAmount = parsedAmount.textBefore.trim();

  // For one-sided semantic fast paths like income/savings, words after the amount are often
  // unrecognized magnitude slang (e.g. "зарплата 12 лямов"). Do not save the bare number
  // with confidence=1; ask OpenAI instead. Own-transfer phrases are excluded because
  // "перевел 500000 на Alif" legitimately carries the target after the amount.
  if (
    trailingAfterAmount
    && (
      INCOME_KEYWORDS_PATTERN.test(leadingBeforeAmount)
      || SAVING_DEPOSIT_KEYWORDS_PATTERN.test(leadingBeforeAmount)
      || isObviousCashWithdrawal(leadingBeforeAmount)
    )
  ) {
    return null;
  }

  const remainder = `${parsedAmount.textBefore} ${parsedAmount.textAfter}`
    .replace(CURRENCY_WORDS_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!remainder) {
    return null;
  }

  let type: 'income' | 'expense' = 'expense';
  let semanticType: TransactionSemanticType | null = null;
  let category = 'other';

  if (SAVING_DEPOSIT_KEYWORDS_PATTERN.test(remainder)) {
    semanticType = 'saving_deposit';
    category = 'transfer';
  } else if (isObviousCashWithdrawal(remainder)) {
    semanticType = 'cash_withdrawal';
    category = 'transfer';
  } else if (isObviousOwnTransfer(remainder)) {
    semanticType = 'own_transfer';
    category = 'transfer';
  } else if (INCOME_KEYWORDS_PATTERN.test(remainder)) {
    type = 'income';
    semanticType = 'income';
    // «зарплата», «аванс» — resolved to the user's income category on create (FT-099)
    category = remainder;
  }

  if (!semanticType) {
    return null;
  }

  const transaction: ParsedTransaction = {
    intent: 'transaction',
    amount,
    category,
    type,
    semanticType,
    needsReview: false,
    date,
    merchant: remainder,
    confidence: 1,
    description: remainder,
  };

  return { transactions: [transaction] };
}

function parseSimpleTextTransaction(text: string, date: string): AnalysisResult | null {
  // «такси 18000 наличными», «наушники 55$» parse like «такси 18000» — the payment words are read
  // separately as account and currency hints (FT-103)
  const normalizedText = stripPaymentWords(text.trim().replace(/\s+/g, ' '));

  if (isComplexText(normalizedText)) {
    return null;
  }

  const parsedAmount = parseSingleAmount(normalizedText);
  if (!parsedAmount) {
    return null;
  }

  // The simple form is "<label> <amount>[ currency]": only a currency word may follow the amount.
  const { amount } = parsedAmount;
  const label = parsedAmount.textBefore.trim();
  const trailing = parsedAmount.textAfter.replace(CURRENCY_WORDS_PATTERN, ' ').trim();

  if (!label || trailing || !/\s$/.test(parsedAmount.textBefore)) {
    return null;
  }

  // Withdrawal wording that the semantic parser did not find obvious ("снял 300000") is ambiguous,
  // not a plain expense: hand it to OpenAI instead of silently inflating real spending.
  if (mentionsCashWithdrawal(normalizedText)) {
    return null;
  }

  const transaction: ParsedTransaction = {
    intent: 'transaction',
    amount,
    // The label itself — «такси», «кофе», a renamed category — is resolved to the user's category on create
    category: label,
    type: 'expense',
    semanticType: 'expense',
    needsReview: false,
    date,
    merchant: label,
    confidence: 1,
    description: label,
  };

  return { transactions: [transaction] };
}

/**
 * The AI read a simple «<label> <amount>» as one record: its note is the person's label, not the AI's retelling (#937) —
 * «Korzinka 40000» stays «Korzinka», not «покупки в супермаркете», so the record is found in «Записи» by the word the
 * person wrote. The AI's category, meaning and merchant stay; without a merchant of its own the label is it.
 */
function withPersonsLabel(parsed: AnalysisResult, simple: AnalysisResult): AnalysisResult {
  const label = simple.transactions[0]?.description;
  if (!label || parsed.transactions.length !== 1 || parsed.withoutAmount?.length) return parsed;
  const [record] = parsed.transactions;
  return { ...parsed, transactions: [{ ...record, description: label, merchant: record.merchant || label }] };
}

/** The answer to «Сколько?» (FT-123): what the person wrote and the amount read from it. */
export interface AmountAnswer {
  /** As written: «18к нал», «45», «60$». The record keeps it. */
  text: string;
  /** The answer as the capture path is to read it, when not as written: «2 сума» read as «2 сум» (#525). */
  readAs?: string;
  /** In the answer's currency, major units, «45» already read as 45 000. */
  amount: number;
  currency: 'UZS' | 'USD';
  /** «нал», «картой» in the answer. */
  kind?: 'cash' | 'card';
}

export interface TextInputOptions {
  /**
   * Where the text came from; recorded on every record (FT-103). Required, as `VoiceInput.source` is (#234): a new
   * caller does not get another's source silently (#308).
   */
  source: RecordSource;
  /** The client's id for the capture (FT-106); its records get «<id>», «<id>:1», … */
  clientId?: string;
  /**
   * The day the phrase was said, YYYY-MM-DD on the user's calendar (FT-175): a phrase from the phone's queue is dated
   * by the day it was typed, not the day it arrived. Today when absent.
   */
  today?: string;
}

export class ProcessTextInputUseCase {
  /** Writes what was read, as the voice path does (#301). */
  private readonly writer: ParsedRecordWriter;

  constructor(
    private openAIService: TranscriptionService,
    createTransactionUseCase: CreateTransactionUseCase,
    private categorySource?: UserCategorySource,
    /** Learned words, so a category a learned pattern gives is not called a guess (FT-138). */
    private learnedWords?: LearnedCategoryWords,
    /** Makes a transfer between own accounts a phrase names (#763). */
    ownTransfers?: OwnTransfers,
    /** «Магазин → категория» (#918): a simple «корзинка 50к» of a rule needs no AI, and the writer applies it. */
    private merchantRules?: MerchantRuleSource,
    /** What the user already looked at (#926): a simple «кофе 30к» goes where they last left «кофе», without the AI. */
    private history?: PaymentHistory
  ) {
    this.writer = new ParsedRecordWriter(createTransactionUseCase, ownTransfers, merchantRules, history);
  }

  async execute(text: string, userId: string, options: TextInputOptions): Promise<ProcessedTransaction> {
    const { source } = options;
    // The user's day, not the UTC one: before 05:00 in Tashkent that is still yesterday (FT-175)
    const today = options.today ?? todayDateOnly();

    // «вчера такси 18к» is the fast paths' too: read without its day word, on the day it names (FT-175)
    const day = phraseDayOf(text, today);
    const obvious = day ? parseObviousSemanticTransaction(day.text, day.date) : null;
    const simple = obvious || !day ? null : parseSimpleTextTransaction(day.text, day.date);
    // A category no word of the record names is a guess (FT-138): the AI's own choice, or «Другое» for a
    // label nothing recognised. The same words decide whether the simple path keeps its label (FT-143)
    const learned = await learnedWordsFor(this.learnedWords, userId);
    const local = obvious ?? (simple ? await this.withNamedCategory(simple, userId, learned, await tentativeWordsFor(this.learnedWords, userId)) : null);
    // Fall back to OpenAI for complex/natural-language inputs, with the user's categories
    const { parsed, fastPath } = local ? { parsed: local, fastPath: true } : await this.readByAI(text, userId, simple, today);

    return this.writer.writeParsed(parsed, {
      text,
      input: 'text',
      clientId: options.clientId,
      source,
      userId,
      fastPath,
      learned,
      today,
    });
  }

  /**
   * The simple «<label> <amount>» keeps its label only when the label — whole or by its words — names exactly
   * one of the user's visible expense categories (FT-143, by the word rule of FT-138); the record then goes
   * there by that category's name. Otherwise null and the phrase goes to the AI like a complex one: the label
   * used to be looked up whole, so «обед с командой» landed in «Другое ?» without ever reaching the AI.
   */
  private async withNamedCategory(
    simple: AnalysisResult,
    userId: string,
    learned: ReadonlyMap<string, readonly string[]>,
    tentative: ReadonlyMap<string, readonly string[]>
  ): Promise<AnalysisResult | null> {
    const [record] = simple.transactions;
    // The user's rule for the label (#918): kept as it is, the writer puts the rule's category
    const named = categoryNamedBy(record.category, await recordCategoriesFor(this.categorySource, userId), learned, tentative);
    if (named) {
      // The shop is the label without the category's word (#926): «Korzinka продукты» is Korzinka, so a rule made from
      // the record finds the next «Korzinka 40000» — and the word, the person's own choice, keeps its category
      const merchant = record.merchant
        ? shopOfLabel(record.merchant, named, named.presetKey ? learned.get(named.presetKey) : undefined)
        : record.merchant;
      const categoryWord = merchant !== record.merchant;
      return { ...simple, transactions: [{ ...record, category: named.name, merchant, ...(categoryWord && { categoryWord }) }] };
    }
    // A label of the user's rule (#918) or one they already left somewhere (#926): the writer puts it there, no AI
    if (await this.hasRule(record.merchant, userId) || await this.hasConfirmed(record.merchant, userId)) return simple;
    return null;
  }

  private async hasConfirmed(merchant: string | undefined, userId: string): Promise<boolean> {
    const key = merchant ? merchantKey(merchant) : '';
    if (!this.history || !key) return false;
    try {
      return (await this.history.confirmedRecords(userId)).some(record => merchantKey(record.merchant) === key);
    } catch (error) {
      logger.warn('Confirmed records could not be read; the phrase is read without them', errorFields(error));
      return false;
    }
  }

  private async hasRule(merchant: string | undefined, userId: string): Promise<boolean> {
    if (!this.merchantRules || !merchant) return false;
    try {
      return (await this.merchantRules.categoryFor(userId, merchant)) !== null;
    } catch (error) {
      logger.warn('Merchant rules could not be read; the phrase is read without them', errorFields(error));
      return false;
    }
  }

  /**
   * The AI's reading of the phrase. A simple «<label> <amount>» sent to it only because its label named no
   * single category is written as before when the AI fails or reads no record from it: «Другое ?» (FT-143).
   */
  private async readByAI(
    text: string,
    userId: string,
    simple: AnalysisResult | null,
    today: string
  ): Promise<{ parsed: AnalysisResult; fastPath: boolean }> {
    const ask = async () =>
      this.openAIService.analyzeInput(text, { ...(await analysisContextFor(this.categorySource, userId)), today });
    if (!simple) return { parsed: await ask(), fastPath: false };

    try {
      const parsed = await ask();
      if (parsed?.transactions?.length || parsed?.withoutAmount?.length) {
        return { parsed: withPersonsLabel(parsed, simple), fastPath: false };
      }
      logger.warn('The AI read no record from a simple phrase; its label is kept');
    } catch (error) {
      logger.warn('The AI could not read a simple phrase; its label is kept', errorFields(error));
    }
    return { parsed: simple, fastPath: true };
  }

  /**
   * Writes an item the phrase named without an amount, now that the person said how much (FT-123: the
   * answer to «Сколько?»). The record is the item — its category, note, date — with the answer's amount,
   * currency and account word, through the same pipeline as a parsed phrase, so its guesses read the same:
   * the text it is read from is the note and the answer («такси 18к нал»), and «18» says it was 18 000.
   * A record refused for what it says comes back as `{ refused }` with the reason; a write that failed is a `CaptureNotSavedError` (#299).
   */
  async executeWithAmount(
    item: ItemWithoutAmount,
    answer: AmountAnswer,
    userId: string,
    options: TextInputOptions
  ): Promise<DetectedTransaction | { refused: NotWrittenItem }> {
    const text = `${item.description} ${answer.readAs ?? answer.text}`.trim();
    const today = options.today ?? todayDateOnly();
    const parsed: ParsedTransaction = {
      intent: 'transaction',
      amount: answer.amount,
      currency: answer.currency,
      paymentKind: answer.kind ?? item.paymentKind,
      category: item.category,
      type: item.type,
      semanticType: item.semanticType,
      // Its date was not the AI's to trust (#300): the record is to check
      needsReview: item.needsReview === true,
      date: item.date || today,
      merchant: item.merchant,
      description: item.description,
    };
    const outcome = await this.writer.writeRecord(parsed, {
      text,
      writtenText: `${item.description} ${answer.text}`.trim(),
      input: 'text',
      hints: detectPaymentHints(text),
      itemCount: 1,
      // One record per answer: its id as is (FT-167)
      clientId: options.clientId,
      source: options.source,
      userId,
      // The parser chose the item's category when it read the phrase
      fastPath: false,
      learned: await learnedWordsFor(this.learnedWords, userId),
      today,
    });
    return 'refused' in outcome ? outcome : outcome.written;
  }
}
