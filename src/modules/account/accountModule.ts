import { AccountRepository } from './domain/accountRepository';
import { AccountMove } from './domain/accountMove';
import { AccountMoveRepository } from './domain/accountMoveRepository';
import { AccountRecordSource } from './domain/accountRecords';
import { CbuRateOnDate, EffectiveRateProvider } from './domain/fxRate';
import { AccountBook, DefaultAccountSource } from './application/accountBook';
import { CreateAccountUseCase, DeleteAccountUseCase, ListAccountsUseCase, UpdateAccountUseCase } from './application/accountUseCases';
import { CreateMoveUseCase, SetMoveDeletedUseCase } from './application/accountMoveUseCases';
import { GetAccountOperationsUseCase } from './application/accountOperations';
import { CompleteFirstLaunchUseCase } from './application/firstLaunchUseCase';
import { FirstLaunchProgress } from './domain/firstLaunch';
import { SavingsGoalBook } from './application/savingsGoals';
import { SqliteSavingsGoalRepository } from './infrastructure/SqliteSavingsGoalRepository';
import { RepositoryFactory } from '../../shared/infrastructure/database/repositoryFactory';
import { StorageError } from '../../shared/domain/errors/AppError';
import { convertUsdToUzsMinor } from '../../shared/domain/money/money';

/** A visible account as «Спросить Kapelka» reads it (#978): the balance, in сум too, and whether a goal saves on it. */
export interface AccountForAsk {
  id: string;
  name: string;
  currency: string;
  balanceMinor: number;
  /** Dollars at the effective rate; null without one. */
  uzsMinor: number | null;
  goal: boolean;
}

/**
 * What the accounts read from other modules, given in createModules(): the default account from settings,
 * the effective USD rate for totals, the CBU rate on a date for exchanges, the records of an account.
 * Tests that build the module themselves may leave any of them out.
 */
export interface AccountModulePorts {
  defaultAccount?: DefaultAccountSource;
  rates?: EffectiveRateProvider;
  cbuRates?: CbuRateOnDate;
  records?: AccountRecordSource;
}

/**
 * Accounts (FT-101): balances computed on read, the total in сум, the account of every new record.
 * The book is the account resolver of the transaction module. Moves between accounts (FT-104):
 * transfers, exchanges, adjustments, and the operations of one account. The first launch (FT-109) sets
 * the opening balances.
 */
export class AccountModule {
  private book: AccountBook;
  private createMove: CreateMoveUseCase;
  private operations: GetAccountOperationsUseCase;
  private savingsGoals?: SavingsGoalBook;

  constructor(
    private repository: AccountRepository,
    ports: AccountModulePorts = {},
    private moveRepository: AccountMoveRepository = RepositoryFactory.createAccountMoveRepository()
  ) {
    this.book = new AccountBook(repository, { defaultAccount: ports.defaultAccount, rates: ports.rates });
    this.createMove = new CreateMoveUseCase(this.book, moveRepository, ports.cbuRates);
    this.operations = new GetAccountOperationsUseCase(this.book, moveRepository, repository, ports.records);
  }

  static create(ports: Required<AccountModulePorts>): AccountModule {
    return new AccountModule(RepositoryFactory.createAccountRepository(), ports);
  }

  /** «Цели» (roadmap №10); on the app's database unless the tests gave one. */
  getSavingsGoals(): SavingsGoalBook {
    this.savingsGoals ??= new SavingsGoalBook(new SqliteSavingsGoalRepository(), this.repository);
    return this.savingsGoals;
  }

  /** The tests: goals on their own database. */
  setSavingsGoals(goals: SavingsGoalBook): void {
    this.savingsGoals = goals;
  }

  /** The visible accounts with balances, and which of them a savings goal saves on (#978). */
  async accountsForAsk(userId: string): Promise<AccountForAsk[]> {
    const summary = await this.book.summary(userId);
    const goals = await this.getSavingsGoals().list(userId);
    const goalAccounts = new Set(goals.success ? goals.data.map(goal => goal.accountId) : []);
    return summary.accounts
      .filter(account => !account.isHidden)
      .map(account => ({
        id: account.id,
        name: account.name,
        currency: account.currency,
        balanceMinor: account.balanceMinor,
        uzsMinor: account.currency === 'UZS'
          ? account.balanceMinor
          : summary.rate ? convertUsdToUzsMinor(account.balanceMinor, summary.rate.rateMinor) : null,
        goal: goalAccounts.has(account.id),
      }));
  }

  getBook(): AccountBook {
    return this.book;
  }

  getRepository(): AccountRepository {
    return this.repository;
  }

  /** The user's moves that are not deleted, oldest first (FT-126: the export of all records). */
  movesOfUser(userId: string): Promise<AccountMove[]> {
    return this.moveRepository.findByUserId(userId);
  }

  getListAccountsUseCase(): ListAccountsUseCase {
    return new ListAccountsUseCase(this.book);
  }

  getCreateAccountUseCase(): CreateAccountUseCase {
    return new CreateAccountUseCase(this.book, this.repository);
  }

  getUpdateAccountUseCase(): UpdateAccountUseCase {
    return new UpdateAccountUseCase(this.book, this.repository);
  }

  getDeleteAccountUseCase(): DeleteAccountUseCase {
    return new DeleteAccountUseCase(this.book, this.repository);
  }

  getCreateMoveUseCase(): CreateMoveUseCase {
    return this.createMove;
  }

  /**
   * Transfers a phrase names (#763), for the capture: made once per client id; refused when the accounts do not allow
   * it (hidden, another currency, a date before opening); a failure to store is thrown.
   */
  ownTransfers(): {
    transfer(request: Parameters<CreateMoveUseCase['transferOnce']>[0]): Promise<{ id: string; repeated: boolean } | { refused: true }>;
  } {
    return {
      transfer: async request => {
        const made = await this.createMove.transferOnce(request);
        if (made.success) return { id: made.data.move.id, repeated: made.data.repeated };
        if (made.error instanceof StorageError) throw made.error;
        return { refused: true };
      },
    };
  }

  getSetMoveDeletedUseCase(): SetMoveDeletedUseCase {
    return new SetMoveDeletedUseCase(this.moveRepository);
  }

  getAccountOperationsUseCase(): GetAccountOperationsUseCase {
    return this.operations;
  }

  /** First launch (FT-109): opening balances dated today; whether it is done lives in the user's settings. */
  getCompleteFirstLaunchUseCase(progress: FirstLaunchProgress): CompleteFirstLaunchUseCase {
    return new CompleteFirstLaunchUseCase(this.book, this.repository, progress);
  }
}
