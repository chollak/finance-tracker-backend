import { Transaction } from '../domain/transactionEntity';
import { TransactionRepository } from '../domain/transactionRepository';
import { Result, ResultHelper } from '../../../shared/domain/types/Result';
import { ValidationError, StorageError } from '../../../shared/domain/errors/AppError';
import { normalizeSemanticType } from '../domain/transactionSemanticType';
import { normalizeNeedsReview } from '../domain/transactionEntity';
import { SubscriptionModule } from '../../subscription/subscriptionModule';
import { UserModule } from '../../user/userModule';
import { resolveUserIdToUUID } from '../../../shared/application/helpers/userIdResolver';
import { getLogger, LogCategory } from '../../../shared/application/logging';
import { Validators } from '../../../shared/application/validation/validators';
import { fromMinor } from '../../../shared/domain/money/money';
import { CategoryResolver, ResolvedCategory } from '../domain/categoryResolver';
import { AccountResolutionInput, AccountResolver, ResolvedAccount } from '../domain/accountResolver';
import { toDateOnly } from '../../../shared/domain/dates/dateOnly';
import { isStoredClientId } from '../domain/clientId';

export interface CreateTransactionOptions {
  /** Automatic paths (AI parser, text fast paths) never write into a hidden category. */
  visibleCategoriesOnly?: boolean;
  /**
   * What the wording said about the account (FT-103): the text to look for account names in, and
   * cash or card.
   */
  accountHint?: {
    text?: string;
    kind?: 'cash' | 'card';
    /** An account's whole name, compared exactly (`AccountResolutionInput.name`, FT-176). */
    name?: string;
    /**
     * The writer means one account by its name (FT-176: the account of a payment's card): a record that goes to any
     * other — the name not found, not given, in another currency — awaits review.
     */
    reviewUnlessNamed?: boolean;
    /** `AccountResolutionInput.createMissing`: a captured phrase may bring «Наличные» or «Доллары» to life. */
    createMissing?: boolean;
  };
  /**
   * Automatic paths may write an amount whose currency no visible account has («55$» without a dollar
   * account): the record keeps its currency on the default account and is flagged for review. Explicit
   * writers get a validation error instead.
   */
  allowCurrencyMismatch?: boolean;
  /** Told where the record went, for the parse response's assumptions. */
  onResolved?: (resolved: { category?: ResolvedCategory; account?: ResolvedAccount }) => void;
  /**
   * Told when the client already sent this `clientId` (FT-106): nothing is created and the id of the
   * earlier record — possibly deleted — is returned.
   */
  onRepeat?: (existing: Transaction) => void;
}

/** A record ready to be written (`prepare`), or the one its `clientId` was written as before (FT-106). */
export interface PreparedRecord {
  transaction: Transaction;
  repeat?: Transaction;
}

/** A record of `createPrepared`: written now, or found as the `repeat` another copy of the request wrote. */
export interface CreatedRecord {
  id: string;
  repeat?: Transaction;
}

const logger = getLogger(LogCategory.TRANSACTION);

export class CreateTransactionUseCase {
  private primaryRepository: TransactionRepository;
  private subscriptionModule?: SubscriptionModule;
  private userModule?: UserModule;
  private categoryResolver?: CategoryResolver;
  private accountResolver?: AccountResolver;

  constructor(primaryRepository: TransactionRepository, categoryResolver?: CategoryResolver, accountResolver?: AccountResolver) {
    this.primaryRepository = primaryRepository;
    this.categoryResolver = categoryResolver;
    this.accountResolver = accountResolver;
  }

  /** Wired after modules are created; see createModules(). */
  setAccountResolver(accountResolver: AccountResolver): void {
    this.accountResolver = accountResolver;
  }

  /**
   * The account the words name, as a record would get it — for a writer that must know an account before it writes
   * (own money moved between two accounts, QA 2026-12-07). Null without a resolver or when it fails.
   */
  async resolveAccount(input: AccountResolutionInput): Promise<ResolvedAccount | null> {
    if (!this.accountResolver) return null;
    const resolved = await this.accountResolver.resolveForRecord(input);
    return resolved.success ? resolved.data : null;
  }

  /** Wired after modules are created; see createModules(). */
  setCategoryResolver(categoryResolver: CategoryResolver): void {
    this.categoryResolver = categoryResolver;
  }

  /**
   * Set subscription dependencies for usage tracking
   * Called after module initialization to avoid circular dependencies
   */
  setSubscriptionDependencies(
    subscriptionModule: SubscriptionModule,
    userModule: UserModule
  ): void {
    this.subscriptionModule = subscriptionModule;
    this.userModule = userModule;
  }

  /**
   * One record written: `prepare`, then `createPrepared` of it alone. The id of the record, or of the one its `clientId`
   * was written as before (`onRepeat`).
   */
  async execute(transaction: Transaction, options: CreateTransactionOptions = {}): Promise<Result<string>> {
    const prepared = await this.prepare(transaction, options);
    if (!prepared.success) return prepared;
    if (prepared.data.repeat) {
      options.onRepeat?.(prepared.data.repeat);
      return ResultHelper.success(prepared.data.repeat.id!);
    }
    const created = await this.createPrepared([prepared.data.transaction]);
    if (!created.success) return created;
    const [record] = created.data;
    if (record.repeat) options.onRepeat?.(record.repeat);
    return ResultHelper.success(record.id);
  }

  /**
   * A record checked and resolved — its amount in minor units, its category, account and currency — and not written:
   * `createPrepared` writes it, alone or with the other records of its phrase (#608). A record whose `clientId` was
   * written before (FT-106) comes back as that `repeat`, with nothing to write. A failure is a refusal of the record
   * (`4xx`) or of a lookup; a lookup may throw, too.
   */
  async prepare(transaction: Transaction, options: CreateTransactionOptions = {}): Promise<Result<PreparedRecord>> {
    // Basic validation
    if (!transaction.userId?.trim()) {
      return ResultHelper.failure(new ValidationError('User ID is required'));
    }

    // A repeat from the offline queue returns the record it created the first time (FT-106)
    if (transaction.clientId !== undefined) {
      if (!isStoredClientId(transaction.clientId)) {
        return ResultHelper.failure(new ValidationError('clientId must be up to 64 letters, digits or «-»', 'clientId'));
      }
      const repeat = await this.findRepeat(transaction.userId, transaction.clientId);
      if (repeat) return ResultHelper.success({ transaction, repeat });
    }

    // Writers send amountMinor (integer minor units) or the legacy amount in сум (FT-097):
    // the bot quick-add, the AI parser, debts and old webapp forms still send `amount`.
    const amountMinor = Validators.moneyAmount(transaction);
    if (!amountMinor.success) {
      return ResultHelper.failure(new ValidationError(amountMinor.error.message, 'amount'));
    }
    transaction.amountMinor = amountMinor.data;
    transaction.amount = fromMinor(amountMinor.data);

    if (!transaction.type || !['income', 'expense'].includes(transaction.type)) {
      return ResultHelper.failure(new ValidationError('Type must be "income" or "expense"'));
    }

    transaction.semanticType = normalizeSemanticType(transaction.semanticType, transaction.type);
    transaction.needsReview = normalizeNeedsReview(transaction.needsReview);
    // A full ISO moment (the bot's quick-add sends one) becomes the Tashkent calendar day
    if (transaction.date) transaction.date = toDateOnly(transaction.date);

    // The category: an id from new clients, or an old id / name / alias from old ones (FT-099)
    let resolvedCategory: ResolvedCategory | undefined;
    let resolvedAccount: ResolvedAccount | undefined;
    if (this.categoryResolver) {
      const resolved = await this.categoryResolver.resolveForRecord({
        userId: transaction.userId,
        type: transaction.type,
        categoryId: transaction.categoryId,
        category: transaction.category,
        visibleOnly: options.visibleCategoriesOnly,
      });
      if (!resolved.success) {
        return ResultHelper.failure(resolved.error);
      }
      transaction.categoryId = resolved.data.id;
      transaction.category = resolved.data.name;
      resolvedCategory = resolved.data;
    }

    // The account and the currency (FT-101, FT-103). An amount is in сум unless the writer says
    // otherwise; a picked account brings its own currency.
    if (this.accountResolver) {
      const account = await this.accountResolver.resolveForRecord({
        userId: transaction.userId,
        accountId: transaction.accountId,
        text: options.accountHint?.text,
        name: options.accountHint?.name,
        kind: options.accountHint?.kind,
        currency: transaction.accountId ? undefined : transaction.currency ?? 'UZS',
        createMissing: options.accountHint?.createMissing,
      });
      if (!account.success) {
        return ResultHelper.failure(account.error);
      }
      transaction.accountId = account.data.id;
      resolvedAccount = account.data;
      if (options.accountHint?.reviewUnlessNamed && account.data.matchedBy !== 'name') transaction.needsReview = true;

      const currency = transaction.currency ?? account.data.currency;
      if (currency !== account.data.currency) {
        if (!options.allowCurrencyMismatch) {
          return ResultHelper.failure(new ValidationError(
            `The amount is in ${currency}, the account «${account.data.name}» is in ${account.data.currency}`,
            'currency'
          ));
        }
        // «55$» without a dollar account: keep the dollars, ask the user to sort it out
        transaction.needsReview = true;
      }
      transaction.currency = currency;
    }
    transaction.currency = transaction.currency ?? 'UZS';
    transaction.source = transaction.source ?? 'manual';
    options.onResolved?.({ category: resolvedCategory, account: resolvedAccount });
    // The category the parse went to (FT-184): a later correction is compared with it, and a rename does not move it
    if (transaction.originalParsing && resolvedCategory) {
      transaction.originalParsing = { ...transaction.originalParsing, categoryId: resolvedCategory.id };
    }
    // The flag the record is written with, whatever put it — the parse, the account, the currency, a large amount: the
    // capture quality report tells a later confirmation from a record that never had one (#681)
    if (transaction.originalParsing) {
      transaction.originalParsing = { ...transaction.originalParsing, needsReviewAtWrite: transaction.needsReview === true };
    }

    return ResultHelper.success({ transaction });
  }

  /**
   * Writes prepared records — one, or the records of a phrase — in one statement (#608): all of them are in, or none
   * is. They are counted in the free limit once they are in, so a phrase that failed takes nothing from it and there is
   * nothing to give back. A process stopped between the write and the count leaves them uncounted: in the user's
   * favour, never a count of a record that is not there.
   */
  async createPrepared(transactions: Transaction[]): Promise<Result<CreatedRecord[]>> {
    try {
      const ids = await this.primaryRepository.createMany(transactions);
      for (const [index, id] of ids.entries()) {
        logger.info('Transaction created', { transactionId: id, userId: transactions[index].userId });
      }
      await this.countCreated(transactions);
      return ResultHelper.success(ids.map(id => ({ id })));
    } catch (error) {
      const repeats = await this.repeatsAfterConflict(transactions, error);
      if (repeats) return ResultHelper.success(repeats);
      logger.error('Error creating transaction', error as Error);
      return ResultHelper.failure(new StorageError('Failed to create transaction'));
    }
  }

  /**
   * Two copies of one request at once: the unique (user, clientId) index lets one in, and the other's statement writes
   * nothing. It answers with the records the first one wrote — once that write is done, so they are looked for a few
   * times. Null for any other failure, or when not every record turned up.
   */
  private async repeatsAfterConflict(transactions: Transaction[], error: unknown): Promise<CreatedRecord[] | null> {
    if (!/UNIQUE/i.test((error as Error)?.message ?? '')) return null;
    if (!transactions.every(transaction => transaction.clientId)) return null;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const repeats = await Promise.all(transactions.map(transaction => this.findRepeat(transaction.userId, transaction.clientId!)))
        .catch(() => null);
      const found = repeats?.filter((repeat): repeat is Transaction => repeat !== null) ?? [];
      if (found.length === transactions.length) return found.map(repeat => ({ id: repeat.id!, repeat }));
      await new Promise(resolve => setTimeout(resolve, 20 * attempt));
    }
    return null;
  }

  private async countCreated(transactions: Transaction[]): Promise<void> {
    if (!this.subscriptionModule || !this.userModule) return;
    for (const transaction of transactions) {
      await this.incrementTransactionCount(transaction.userId);
    }
  }

  private async findRepeat(userId: string, clientId: string): Promise<Transaction | null> {
    const records = await this.primaryRepository.findByClientId(userId, clientId);
    return records.find(record => record.clientId === clientId) ?? null;
  }

  /**
   * Increment transaction count in usage limits
   * Resolves telegramId to UUID if needed
   */
  private async incrementTransactionCount(userId: string): Promise<void> {
    try {
      // A UUID stays as it is; going to getOrCreate as a telegramId it made a phantom user (FT-171)
      const ownerId = await resolveUserIdToUUID(userId, this.userModule!);

      await this.subscriptionModule!.getIncrementUsageUseCase().execute({
        userId: ownerId,
        limitType: 'transactions',
      });
    } catch (error) {
      // Log but don't fail the transaction creation
      logger.error('Failed to increment transaction count', error as Error);
    }
  }
}
