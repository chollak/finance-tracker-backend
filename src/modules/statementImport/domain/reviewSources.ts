import { Account } from '../../account/domain/account';
import { AccountMove } from '../../account/domain/accountMove';
import { Category } from '../../category/domain/category';
import { Transaction } from '../../transaction/domain/transactionEntity';

/**
 * What the review of a statement (#625) reads; wired to the account, transaction and category modules and to the
 * learned patterns in createModules(). Only reads.
 */
export interface StatementReviewSources {
  /** All of the user's accounts, hidden ones too: a card may be mapped to a hidden account. */
  accounts(userId: string): Promise<Account[]>;
  /** The user's records that are not deleted, in any order. */
  records(userId: string): Promise<Transaction[]>;
  /** The user's moves that are not deleted, in any order. */
  moves(userId: string): Promise<AccountMove[]>;
  /** The user's categories, hidden ones too (a guess takes only visible ones). */
  categories(userId: string): Promise<Category[]>;
  /** Merchants payment corrections tied to a starter category, by `merchantKey` → starter key (FT-184). */
  learnedMerchants(): Promise<ReadonlyMap<string, string>>;
}

/** What an operation of the statement was written as when it was accepted before (#626). */
export interface StatementLink {
  kind: 'record' | 'move';
  id: string;
}

/**
 * The operations written by an earlier commit of a statement (#626), by `externalId`: a statement loaded again shows
 * them as already in Kapelka. The commit (#626) gives the implementation; until then nothing is linked.
 */
export interface StatementLinks {
  linksOf(userId: string, externalIds: readonly string[]): Promise<ReadonlyMap<string, StatementLink>>;
}

/** No operation was written from a statement yet: the default until the commit (#626) wires its own. */
export const NO_STATEMENT_LINKS: StatementLinks = {
  linksOf: async () => new Map(),
};
