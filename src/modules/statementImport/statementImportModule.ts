import { DataSource } from 'typeorm';
import { ResultHelper } from '../../shared/domain/types/Result';
import { CreateTransactionUseCase } from '../transaction/application/createTransaction';
import { AccountBook } from '../account/application/accountBook';
import { AccountMove } from '../account/domain/accountMove';
import { AppDataSource, createWriteDataSource } from '../../shared/infrastructure/database/database.config';
import { CommitStatementUseCase } from './application/commitStatement';
import { ParseReceiptUseCase } from './application/parseReceipt';
import { ParseStatementUseCase } from './application/parseStatement';
import { ReviewStatementUseCase } from './application/reviewStatement';
import { StatementReviewSources } from './domain/reviewSources';
import { StatementCommitSources } from './domain/statementCommitStore';
import { StatementImportLedger } from './domain/statementLedger';
import { WorkbookReader } from './domain/workbook';
import { SqliteStatementCommitStore } from './infrastructure/SqliteStatementCommitStore';
import { SqliteStatementImportLedger } from './infrastructure/SqliteStatementImportLedger';
import { XlsxWorkbookReader } from './infrastructure/xlsxWorkbookReader';

/**
 * What the commit reads, from the modules it reads it of: a record is prepared as every writer's is, and accounts and
 * balances are the account book's (`createModules()` wires it; tests wire their own data source the same way).
 */
export function commitSourcesFrom(
  createTransaction: CreateTransactionUseCase, book: AccountBook, moves?: (userId: string) => Promise<AccountMove[]>,
): StatementCommitSources {
  return {
    prepareRecord: async record => {
      const prepared = await createTransaction.prepare(record);
      return prepared.success ? ResultHelper.success(prepared.data.transaction) : prepared;
    },
    accounts: userId => book.listForUser(userId),
    balances: async userId => (await book.summary(userId)).accounts,
    ...(moves ? { moves } : {}),
  };
}

/**
 * Bank statements (#449): a TBC card statement or a Payme export read into one list of operations (#624), and what the
 * user accepted of it written once (#626). Matching the operations with the records is #625.
 */
export class StatementImportModule {
  private parseStatement: ParseStatementUseCase;
  private parseReceipt = new ParseReceiptUseCase();
  private commitStatement?: CommitStatementUseCase;
  private commitStore?: SqliteStatementCommitStore;
  private ledger: StatementImportLedger;

  constructor(
    reader: WorkbookReader,
    commit?: { sources: StatementCommitSources; dataSource: DataSource },
    private reviewSources?: StatementReviewSources
  ) {
    this.parseStatement = new ParseStatementUseCase(reader);
    const dataSource = commit?.dataSource ?? AppDataSource;
    this.ledger = new SqliteStatementImportLedger(dataSource);
    if (commit) {
      // The commit's own connection to the file the app's is open on — opened at the first commit, after the migrations
      this.commitStore = new SqliteStatementCommitStore(() => createWriteDataSource(String(dataSource.options.database)));
      this.commitStatement = new CommitStatementUseCase(commit.sources, this.commitStore);
    }
  }

  /** Without `sources` the module only reads files: `POST /api/statements/commit` is not mounted. */
  /** `commit` and `review` are given in createModules(); a test may leave out what it does not use. */
  static create(
    sources: { commit?: StatementCommitSources; review?: StatementReviewSources } = {},
    dataSource: DataSource = AppDataSource
  ): StatementImportModule {
    return new StatementImportModule(
      new XlsxWorkbookReader(), sources.commit && { sources: sources.commit, dataSource }, sources.review
    );
  }

  getParseStatementUseCase(): ParseStatementUseCase {
    return this.parseStatement;
  }

  /** A bank's receipt shared to the iOS app (#629), read from its text into a statement's operations. */
  getParseReceiptUseCase(): ParseReceiptUseCase {
    return this.parseReceipt;
  }

  /** The review (#625) reads accounts, records, moves, categories and learned merchants; wired by createModules(). */
  /** The review of a statement (#625), with the ledger of earlier commits (#626); undefined until its sources are wired. */
  getReviewStatementUseCase(): ReviewStatementUseCase | undefined {
    return this.reviewSources ? new ReviewStatementUseCase(this.reviewSources, this.ledger) : undefined;
  }

  getCommitStatementUseCase(): CommitStatementUseCase | undefined {
    return this.commitStatement;
  }

  /** «Already written by an earlier statement?» — for the review (#625). */
  getImportLedger(): StatementImportLedger {
    return this.ledger;
  }

  /** Closes the commit's connection, if a commit opened it. */
  async close(): Promise<void> {
    await this.commitStore?.close();
  }
}
