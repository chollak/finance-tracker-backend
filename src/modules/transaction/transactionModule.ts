import { CreateTransactionUseCase } from './application/createTransaction';
import { GetTransactionHistoryUseCase } from './application/getTransactionHistory';
import { GetPeriodTotalsUseCase } from './application/getPeriodTotals';
import { GetFrequentRecordsUseCase } from './application/getFrequentRecords';
import { GetMonthAnalyticsUseCase } from './application/getMonthAnalytics';
import { GetCategoryAnalyticsUseCase } from './application/getCategoryAnalytics';
import { GetTransactionByIdUseCase } from './application/getTransactionById';
import { DeleteTransactionUseCase, RestoreTransactionUseCase } from './application/deleteTransaction';
import { UpdateTransactionUseCase } from './application/updateTransaction';
import { TransactionRepository } from './domain/transactionRepository';
import { CategoryResolver } from './domain/categoryResolver';
import { AccountResolver } from './domain/accountResolver';
import { CategoryLessons } from './domain/categoryLessons';
import { PeriodTotalsService, UsdRateSource } from './application/periodTotalsService';
import { AskKapelkaUseCase, QuestionAnswerer } from './application/askKapelka';
import { GetSoonPaymentsUseCase } from './application/getSoonPayments';
import { Transaction } from './domain/transactionEntity';
import { RepositoryFactory } from '../../shared/infrastructure/database/repositoryFactory';
import { SubscriptionModule } from '../subscription/subscriptionModule';
import { UserModule } from '../user/userModule';
import { KeyedQueue } from '../../shared/application/concurrency/keyedQueue';

export class TransactionModule {
  private deleteTransactionUseCase: DeleteTransactionUseCase;
  private createTransactionUseCase: CreateTransactionUseCase;
  private categoryResolver?: CategoryResolver;
  private accountResolver?: AccountResolver;
  private categoryLessons?: CategoryLessons;
  private questionAnswerer?: QuestionAnswerer;
  private periodTotals = new PeriodTotalsService();
  /** One queue for every edit of a record, whichever use case makes it (#491). */
  private recordEdits = new KeyedQueue();

  private restoreTransactionUseCase: RestoreTransactionUseCase;

  constructor(private repository: TransactionRepository) {
    this.deleteTransactionUseCase = new DeleteTransactionUseCase(repository);
    this.restoreTransactionUseCase = new RestoreTransactionUseCase(repository);
    this.createTransactionUseCase = new CreateTransactionUseCase(repository);
  }

  static create(): TransactionModule {
    const repository = RepositoryFactory.createTransactionRepository();
    return new TransactionModule(repository);
  }

  /**
   * Set subscription dependencies for usage tracking
   * Called after all modules are created to avoid circular dependencies
   */
  setSubscriptionDependencies(
    subscriptionModule: SubscriptionModule,
    userModule: UserModule
  ): void {
    this.deleteTransactionUseCase.setSubscriptionDependencies(
      subscriptionModule,
      userModule
    );
    this.restoreTransactionUseCase.setSubscriptionDependencies(subscriptionModule, userModule);
    this.createTransactionUseCase.setSubscriptionDependencies(
      subscriptionModule,
      userModule
    );
  }

  /** Categories live in the category module (FT-099); wired by createModules(). */
  setCategoryResolver(categoryResolver: CategoryResolver): void {
    this.categoryResolver = categoryResolver;
    this.createTransactionUseCase.setCategoryResolver(categoryResolver);
  }

  /** A category correction teaches the parser (FT-184); wired by createModules(). */
  setCategoryLessons(categoryLessons: CategoryLessons): void {
    this.categoryLessons = categoryLessons;
  }

  /** Dollars in totals convert at the user's effective rate (FT-103); wired by createModules(). */
  setUsdRateSource(rates: UsdRateSource): void {
    this.periodTotals.setRateSource(rates);
  }

  /** The one place period totals are computed (FT-103). */
  getPeriodTotalsService(): PeriodTotalsService {
    return this.periodTotals;
  }

  /** Accounts live in the account module (FT-101); wired by createModules(). */
  setAccountResolver(accountResolver: AccountResolver): void {
    this.accountResolver = accountResolver;
    this.createTransactionUseCase.setAccountResolver(accountResolver);
  }

  getCreateTransactionUseCase(): CreateTransactionUseCase {
    return this.createTransactionUseCase;
  }

  /** The records a client sent under this id, deleted ones too (FT-106). */
  findByClientId(userId: string, clientId: string): Promise<Transaction[]> {
    return this.repository.findByClientId(userId, clientId);
  }

  /** Records written to one of the user's accounts, for the account screen (FT-104): only the account's, in SQL (#840). */
  recordsOfAccount(userId: string, accountId: string, range?: { from?: string; to?: string }): Promise<Transaction[]> {
    return this.repository.findByAccount(userId, accountId, range);
  }

  /** The day of the account's newest record before `day` (FT-118): the account screen's «раньше». */
  latestAccountDayBefore(userId: string, accountId: string, day: string): Promise<string | null> {
    return this.repository.findLatestAccountDayBefore(userId, accountId, day);
  }

  getTransactionHistoryUseCase(): GetTransactionHistoryUseCase {
    return new GetTransactionHistoryUseCase(this.repository, this.periodTotals);
  }

  /** Income and expenses of a period for the month tiles on Home (FT-111). */
  getPeriodTotalsUseCase(): GetPeriodTotalsUseCase {
    return new GetPeriodTotalsUseCase(this.repository, this.periodTotals);
  }

  /** Where the money goes in a month, compared fairly (FT-120). */
  getMonthAnalyticsUseCase(): GetMonthAnalyticsUseCase {
    return new GetMonthAnalyticsUseCase(this.repository, this.periodTotals);
  }

  /** One category of a month: by day and its operations (FT-120). Needs the category resolver. */
  getCategoryAnalyticsUseCase(): GetCategoryAnalyticsUseCase | undefined {
    return this.categoryResolver ? new GetCategoryAnalyticsUseCase(this.repository, this.periodTotals, this.categoryResolver) : undefined;
  }

  /** «Спросить Kapelka» (roadmap №9): the AI answers from the facts; wired by createModules(). */
  setQuestionAnswerer(answerer: QuestionAnswerer): void {
    this.questionAnswerer = answerer;
  }

  /** A question about the user's own money (roadmap №9). Needs the answerer. */
  getAskKapelkaUseCase(): AskKapelkaUseCase | undefined {
    return this.questionAnswerer ? new AskKapelkaUseCase(this.repository, this.periodTotals, this.questionAnswerer) : undefined;
  }

  /** «Скоро» on Home of the Mini App (#789): the regular payments of the next days. */
  getSoonPaymentsUseCase(): GetSoonPaymentsUseCase {
    return new GetSoonPaymentsUseCase(this.repository);
  }

  /** The frequent expenses for the quick chips over the composer (FT-114). */
  getFrequentRecordsUseCase(): GetFrequentRecordsUseCase {
    return new GetFrequentRecordsUseCase(this.repository);
  }

  getGetTransactionByIdUseCase(): GetTransactionByIdUseCase {
    return new GetTransactionByIdUseCase(this.repository);
  }

  getRestoreTransactionUseCase(): RestoreTransactionUseCase {
    return this.restoreTransactionUseCase;
  }

  getDeleteTransactionUseCase(): DeleteTransactionUseCase {
    return this.deleteTransactionUseCase;
  }

  getUpdateTransactionUseCase(): UpdateTransactionUseCase {
    return new UpdateTransactionUseCase(
      this.repository, this.categoryResolver, this.accountResolver, this.categoryLessons, this.recordEdits
    );
  }

  getRepository(): TransactionRepository {
    return this.repository;
  }
}
