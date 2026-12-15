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
import { AskAccountSource, AskKapelkaUseCase, QuestionAnswerer } from './application/askKapelka';
import { AssistantCommands } from './application/assistantCommands';
import { GetSoonPaymentsUseCase } from './application/getSoonPayments';
import { Transaction } from './domain/transactionEntity';
import { RepositoryFactory } from '../../shared/infrastructure/database/repositoryFactory';
import { UsageCounting } from './application/usageCounting';
import { KeyedQueue } from '../../shared/application/concurrency/keyedQueue';

/**
 * What records read from other modules, given in createModules(): the user's categories (FT-099) and accounts (FT-101),
 * the lessons a category correction teaches (FT-184), the USD rate of totals (FT-103), the usage counters of
 * subscriptions, the AI that answers «Спросить Kapelka» (roadmap №9). Tests that build the module themselves may
 * leave any of them out.
 */
export interface TransactionModulePorts {
  categoryResolver?: CategoryResolver;
  accountResolver?: AccountResolver;
  categoryLessons?: CategoryLessons;
  usdRates?: UsdRateSource;
  subscriptions?: UsageCounting;
  questionAnswerer?: QuestionAnswerer;
  /** The accounts «Спросить Kapelka» counts what can be put aside from (#978). */
  askAccounts?: AskAccountSource;
}

export class TransactionModule {
  private deleteTransactionUseCase: DeleteTransactionUseCase;
  private createTransactionUseCase: CreateTransactionUseCase;
  private categoryResolver?: CategoryResolver;
  private accountResolver?: AccountResolver;
  private categoryLessons?: CategoryLessons;
  private questionAnswerer?: QuestionAnswerer;
  private askAccounts?: AskAccountSource;
  private periodTotals: PeriodTotalsService;
  /** One queue for every edit of a record, whichever use case makes it (#491). */
  private recordEdits = new KeyedQueue();

  private restoreTransactionUseCase: RestoreTransactionUseCase;

  constructor(private repository: TransactionRepository, ports: TransactionModulePorts = {}) {
    this.categoryResolver = ports.categoryResolver;
    this.accountResolver = ports.accountResolver;
    this.categoryLessons = ports.categoryLessons;
    this.questionAnswerer = ports.questionAnswerer;
    this.askAccounts = ports.askAccounts;
    this.periodTotals = new PeriodTotalsService(ports.usdRates);
    this.deleteTransactionUseCase = new DeleteTransactionUseCase(repository, ports.subscriptions);
    this.restoreTransactionUseCase = new RestoreTransactionUseCase(repository, ports.subscriptions);
    this.createTransactionUseCase = new CreateTransactionUseCase(
      repository, ports.categoryResolver, ports.accountResolver, ports.subscriptions
    );
  }

  static create(ports: Required<TransactionModulePorts>): TransactionModule {
    return new TransactionModule(RepositoryFactory.createTransactionRepository(), ports);
  }

  /** The one place period totals are computed (FT-103). */
  getPeriodTotalsService(): PeriodTotalsService {
    return this.periodTotals;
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

  /** A question about the user's own money (roadmap №9), or a command over past records (#896). Needs the answerer. */
  getAskKapelkaUseCase(): AskKapelkaUseCase | undefined {
    if (!this.questionAnswerer) return undefined;
    const commands = new AssistantCommands(
      this.repository, this.getUpdateTransactionUseCase(), this.deleteTransactionUseCase, this.restoreTransactionUseCase
    );
    return new AskKapelkaUseCase(this.repository, this.periodTotals, this.questionAnswerer, commands, undefined, this.askAccounts);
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
