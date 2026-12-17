import { CreateTransactionUseCase } from '../../transaction/application/createTransaction';
import { Transaction } from '../../transaction/domain/transactionEntity';
import { APPLE_PAY_SOURCE, RecordCurrency } from '../../transaction/domain/recordSource';
import { ResolvedAccount } from '../../transaction/domain/accountResolver';
import { ResolvedCategory } from '../../transaction/domain/categoryResolver';
import { Result, ResultHelper } from '../../../shared/domain/types/Result';
import { fromMinor } from '../../../shared/domain/money/money';
import { errorFields, getLogger, LogCategory } from '../../../shared/application/logging';
import { TranscriptionService } from '../domain/transcriptionService';
import { UserCategorySource } from '../domain/categoryPrompt';
import { categoryNamedBy, categoryNamedIn, CategoryOfRecord, LearnedCategoryWords, MerchantRuleSource } from '../domain/categoryGuess';
import { merchantKey } from '../domain/lessonWords';
import { ConfirmedRecord, PaymentHistory } from '../domain/paymentHistory';
import { CaptureAssumption, DetectedTransaction } from '../domain/processedTransaction';
import { PaymentPendingReason } from '../../quickCapture/domain/paymentCapture';
import { DEFAULT_TIME_ZONE } from '../../../shared/domain/dates/dateOnly';
import { analysisContextFor, learnedWordsFor, recordCategoriesFor } from './captureSources';

const logger = getLogger(LogCategory.TRANSACTION);

/** The note of a payment Wallet gave no merchant for: says where it came from. */
const NOTE_WITHOUT_MERCHANT = 'Оплата Apple Pay';
const OTHER = 'Другое';

export interface RecordPaymentInput {
  userId: string;
  userName?: string;
  /** Exactly as it came, in minor units of `currency`. */
  amountMinor: number;
  currency: RecordCurrency;
  merchant?: string;
  /** The account the phone maps the card to, by name. */
  accountName?: string;
  clientId: string;
  /** YYYY-MM-DD on the user's calendar: the day of the payment. */
  date: string;
  /** The phone chose the amount (a transit tap without one from Wallet): the record awaits review. */
  needsReview?: boolean;
  /** No amount to write (#986): the record has 0, awaits review, and its note says why and when. */
  pendingReason?: PaymentPendingReason;
  /** For `foreign_currency`: Wallet's amount as text, «12,50 EUR». */
  walletAmount?: string;
  /** When the payment was made: its time goes into the note of a pending one. */
  paidAt?: Date;
}

/**
 * The note of a payment with no amount to write (#986): the reason, the amount Wallet gave in another currency, and the
 * time of the payment in Tashkent — the user fills the amount in later, from the bank, and needs the moment to find it.
 * «Apple Pay не прислал сумму · 09:47», «Валюта не UZS: 12,50 EUR · 09:47».
 */
export function pendingPaymentNote(reason: PaymentPendingReason, paidAt: Date, walletAmount?: string): string {
  const time = new Intl.DateTimeFormat('ru-RU', {
    timeZone: DEFAULT_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(paidAt);
  const head = reason === 'no_amount'
    ? PENDING_NOTE_NO_AMOUNT
    : walletAmount ? `${PENDING_NOTE_FOREIGN}: ${walletAmount}` : PENDING_NOTE_FOREIGN;
  return `${head} · ${time}`;
}

/** The first words of the note of a pending payment: the phone tells the reason by them (#986). */
export const PENDING_NOTE_NO_AMOUNT = 'Apple Pay не прислал сумму';
export const PENDING_NOTE_FOREIGN = 'Валюта не UZS';

/**
 * How the category was chosen: by the user's rule for this merchant (roadmap №4) or a correction of a payment at this
 * very merchant (FT-184) — both `merchant` —, by the merchant's words,
 * by the AI, or «Другое» because none could.
 */
type CategoryChoice = { name: string; categoryId?: string; chosenBy: 'merchant' | 'confirmed' | 'words' | 'ai' | 'fallback' };

/** The AI's choice or «Другое»: a guess the user is asked to look at (#920). */
const isGuess = (choice: CategoryChoice) => choice.chosenBy === 'ai' || choice.chosenBy === 'fallback';

/**
 * Writes a card payment the iOS app sent ready (FT-176): the amount, currency and day as they came, never parsed like
 * a phrase. The category is the one a correction tied to exactly this merchant (FT-184), else the one the merchant
 * names — the user's category name, the dictionary, learned words — else the AI's choice of the category alone, else
 * «Другое»; either of the last two is a guess («?»). The account is the
 * one of exactly the card's account name — the phone's names are typed by hand; any other awaits review.
 */
export class RecordPaymentUseCase {
  constructor(
    private openAIService: TranscriptionService,
    private createTransactionUseCase: CreateTransactionUseCase,
    private categorySource?: UserCategorySource,
    private learnedWords?: LearnedCategoryWords,
    private merchantRules?: MerchantRuleSource,
    /** What the user already looked at (#920): the category they left at a merchant, the payments needing no look. */
    private history?: PaymentHistory
  ) {}

  async execute(input: RecordPaymentInput): Promise<Result<DetectedTransaction>> {
    const learned = await learnedWordsFor(this.learnedWords, input.userId);
    const confirmed = await this.confirmedAt(input.merchant, input.userId);
    const choice = await this.categoryOf(input.merchant, input.userId, learned, confirmed);
    const pending = input.pendingReason !== undefined;
    const note = input.pendingReason
      ? pendingPaymentNote(input.pendingReason, input.paidAt ?? new Date(), input.walletAmount)
      : input.merchant ?? NOTE_WITHOUT_MERCHANT;
    const amount = fromMinor(input.amountMinor);
    const transaction: Transaction = {
      date: input.date,
      category: choice.name,
      ...(choice.categoryId && { categoryId: choice.categoryId }),
      description: note,
      amount,
      amountMinor: input.amountMinor,
      currency: input.currency,
      source: APPLE_PAY_SOURCE,
      clientId: input.clientId,
      type: 'expense',
      semanticType: 'expense',
      // «!» (#920): the phone chose the amount (a transit tap), or the category is a guess; the account adds its own
      needsReview: pending || input.needsReview === true || isGuess(choice),
      userId: input.userId,
      userName: input.userName,
      merchant: input.merchant,
      // The words a correction teaches (FT-138, FT-184): the merchant's, for the next payment there — never the
      // note of a payment without one, which is the server's words
      originalText: input.merchant,
    };

    let account: ResolvedAccount | undefined;
    let category: ResolvedCategory | undefined;
    const created = await this.createTransactionUseCase.execute(transaction, {
      visibleCategoriesOnly: true,
      // Typed by hand on the phone, so only the whole name counts: «Humo Black» is not «Humo» (FT-176 review)
      accountHint: { name: input.accountName, reviewUnlessNamed: true },
      allowCurrencyMismatch: true,
      amountPending: pending,
      onResolved: resolved => {
        account = resolved.account;
        category = resolved.category;
        // The same payment as one the user already looked at — merchant, account, amount, category — needs no look
        // again (#920): the daily fare on the same card. Dollars on a сум account are asked always
        // A fare the phone chose (#982) is never «the same payment»: Wallet gave neither amount nor merchant, so a shop
        // tap Wallet had no data for yet looks exactly like the metro — it asks every time
        const sameCurrency = !resolved.account || resolved.account.currency === input.currency;
        if (transaction.needsReview && input.needsReview !== true && !pending && sameCurrency && confirmed.some(record =>
          record.accountId === resolved.account?.id && record.amountMinor === input.amountMinor
          && record.categoryId === resolved.category?.id && record.currency === input.currency)) {
          transaction.needsReview = false;
        }
        // Told before the record is stored: what the parse gave is the category it went to, not the AI's raw name
        transaction.originalParsing = {
          amount, category: resolved.category?.name ?? choice.name, type: 'expense', semanticType: 'expense', needsReview: false,
          merchant: input.merchant,
        };
      },
    });
    if (!created.success) return ResultHelper.failure(created.error);

    return ResultHelper.success({
      id: created.data,
      amount,
      amountMinor: input.amountMinor,
      currency: transaction.currency,
      accountId: transaction.accountId,
      accountName: account?.name,
      assumptions: paymentAssumptions({ merchant: input.merchant ?? '', choice, category, learned, account, currency: input.currency }),
      category: transaction.category,
      categoryId: transaction.categoryId,
      type: 'expense',
      semanticType: 'expense',
      needsReview: transaction.needsReview,
      date: transaction.date,
      merchant: input.merchant,
      description: note,
    });
  }

  private async categoryOf(
    merchant: string | undefined,
    userId: string,
    learned: ReadonlyMap<string, readonly string[]>,
    confirmed: readonly ConfirmedRecord[]
  ): Promise<CategoryChoice> {
    if (!merchant) return { name: OTHER, chosenBy: 'fallback' };
    const ruled = await this.ruledCategoryOf(merchant, userId);
    if (ruled) return { name: ruled.name, chosenBy: 'merchant' };
    const categories = await recordCategoriesFor(this.categorySource, userId);
    const corrected = await this.correctedCategoryOf(merchant, userId, categories);
    if (corrected) return { name: corrected.name, chosenBy: 'merchant' };
    // The category the user last left at this merchant (#920): looked at, so not a guess
    if (confirmed.length > 0) return { name: '', categoryId: confirmed[0].categoryId, chosenBy: 'confirmed' };
    const named = categoryNamedBy(merchant, categories, learned);
    if (named) return { name: named.name, chosenBy: 'words' };
    try {
      const name = await this.openAIService.categoryOfMerchant(merchant, await analysisContextFor(this.categorySource, userId));
      return { name, chosenBy: 'ai' };
    } catch (error) {
      logger.warn('The AI could not choose the category of a payment; it goes to «Другое»', errorFields(error));
      return { name: OTHER, chosenBy: 'fallback' };
    }
  }

  /** The user's records at exactly this merchant (`merchantKey`) without «!», newest first; none when unreadable. */
  private async confirmedAt(merchant: string | undefined, userId: string): Promise<ConfirmedRecord[]> {
    const key = merchant ? merchantKey(merchant) : '';
    if (!this.history || !key) return [];
    try {
      return (await this.history.confirmedRecords(userId)).filter(record => merchantKey(record.merchant) === key);
    } catch (error) {
      logger.warn('Confirmed records could not be read; the payment is categorised without them', errorFields(error));
      return [];
    }
  }

  /** The category of the user's own rule for this merchant (roadmap №4); a rule that cannot be read gives none. */
  private async ruledCategoryOf(merchant: string, userId: string): Promise<{ name: string } | null> {
    if (!this.merchantRules) return null;
    try {
      return await this.merchantRules.categoryFor(userId, merchant);
    } catch (error) {
      logger.warn('Merchant rules could not be read; the payment is categorised without them', errorFields(error));
      return null;
    }
  }

  /** The visible starter category the user's correction tied this merchant to, matched whole (`merchantKey`, FT-184). */
  private async correctedCategoryOf(
    merchant: string,
    userId: string,
    categories: readonly CategoryOfRecord[]
  ): Promise<CategoryOfRecord | null> {
    try {
      const presetKey = (await this.learnedWords?.learnedMerchants?.(userId))?.get(merchantKey(merchant));
      if (!presetKey) return null;
      return categories.find(category => category.type === 'expense' && category.presetKey === presetKey) ?? null;
    } catch (error) {
      logger.warn('Learned merchants could not be read; the payment is categorised without them', errorFields(error));
      return null;
    }
  }
}

/**
 * What a payment's record took for granted: a category its merchant does not name (FT-138: the AI's choice, «Другое»),
 * the account when it is not the one of the card's name, dollars on a сум account. Never «thousands»: the amount came
 * as it is.
 */
function paymentAssumptions(input: {
  merchant: string;
  choice: CategoryChoice;
  category?: ResolvedCategory;
  learned: ReadonlyMap<string, readonly string[]>;
  account?: ResolvedAccount;
  currency: RecordCurrency;
}): CaptureAssumption[] {
  const assumptions: CaptureAssumption[] = [];
  const { category, account } = input;
  const name = category?.name ?? input.choice.name;
  const learnedWords = category?.presetKey ? input.learned.get(category.presetKey) : undefined;
  const namedByMerchant = category
    ? categoryNamedIn(input.merchant, { name, type: category.type, presetKey: category.presetKey }, learnedWords)
    : false;
  const chosenByWords = !isGuess(input.choice);
  if (!chosenByWords && !namedByMerchant) {
    assumptions.push({ kind: 'category', name });
  }

  if (account) {
    assumptions.push({ kind: 'account', name: account.name, reason: account.matchedBy === 'name' ? 'hint' : 'default' });
    if (input.currency === 'USD' && account.currency !== 'USD') {
      assumptions.push({ kind: 'currency', currency: 'USD', reason: 'no_usd_account' });
    }
  }
  return assumptions;
}
