import { Result } from '../../../shared/domain/types/Result';
import { Transaction } from '../../transaction/domain/transactionEntity';
import { AccountMove } from '../../account/domain/accountMove';
import { Currency } from '../../account/domain/account';
import { ImportKind } from './statementLedger';
import { CommitMatchItem } from './statementCommit';

/** A record checked and resolved — category, account, currency — with its `clientId`, ready to insert. */
export interface PlannedRecord {
  externalId: string;
  transaction: Transaction;
}

/** A transfer between own accounts, checked, with its id made. */
export interface PlannedMove {
  externalIds: string[];
  move: AccountMove;
}

/** What an item of the commit is now: written by this commit, or found written before (`repeat`). */
export interface CommittedItem {
  externalIds: string[];
  kind: ImportKind;
  id: string;
  repeat: boolean;
}

export interface CommitOutcome {
  /** In the order of the plan. */
  records: CommittedItem[];
  moves: CommittedItem[];
}

/**
 * Writes a commit (#626) in one SQLite transaction: the new records, the new moves and a row of `statement_imports`
 * for every operation — all in, or nothing. An operation written before (by its row there, or a record by its
 * `clientId`) is not written again; the item comes back as a `repeat` of what it became. Throws on a storage failure,
 * having written nothing.
 */
export interface StatementCommitStore {
  /**
   * `matched` (#919): «уже есть» pairs linked too — an operation linked before, or a target that is not the user's, is
   * left as it is.
   */
  commit(userId: string, plan: { records: PlannedRecord[]; moves: PlannedMove[]; matched?: CommitMatchItem[] }): Promise<CommitOutcome>;
}

/** An account as the commit checks it. */
export interface StatementAccount {
  id: string;
  name: string;
  currency: Currency;
  isHidden: boolean;
  openingDate: string;
}

/** An account with its balance after the commit, for «Сверьте остаток» (the design's «Выписка · готово»). */
export interface StatementAccountBalance {
  id: string;
  name: string;
  currency: Currency;
  balanceMinor: number;
}

/**
 * An adjustment of the account written after an operation this commit wrote had happened (#976): the balance typed then
 * already held that operation, so now it may count twice. The screen offers to take the adjustment back.
 */
export interface EarlierAdjustment {
  id: string;
  /** The day it is booked on, `YYYY-MM-DD`. */
  date: string;
  /** The signed difference it wrote. */
  amountMinor: number;
  /** When it was written, ISO. */
  createdAt: string;
}

/** The commit's answer for an account: its balance and the adjustments the commit may have made wrong (#976). */
export interface CommittedAccount extends StatementAccountBalance {
  earlierAdjustments: EarlierAdjustment[];
}

/** What the commit reads of the other modules (#626), wired in `createModules()`. */
export interface StatementCommitSources {
  /**
   * A record checked and resolved as every writer's is (`CreateTransactionUseCase.prepare`), not written: another
   * user's account or category, a hidden account, an account in dollars are refusals.
   */
  prepareRecord(record: Transaction): Promise<Result<Transaction>>;
  /** The user's accounts, hidden ones too; a new user gets «Карта». */
  accounts(userId: string): Promise<StatementAccount[]>;
  /** Every account of the user with its balance, in the user's order. */
  balances(userId: string): Promise<StatementAccountBalance[]>;
  /** The user's moves that are not deleted (#976: its adjustments); none when not wired. */
  moves?(userId: string): Promise<AccountMove[]>;
}
