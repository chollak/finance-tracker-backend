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
  /** Merchants the user's payment corrections tied to a starter category, by `merchantKey` → starter key (FT-184, #758). */
  learnedMerchants(userId: string): Promise<ReadonlyMap<string, string>>;
  /** The user's rules «магазин → категория» (roadmap №4), by `merchantKey` → category id. Optional for older wiring. */
  merchantRules?(userId: string): Promise<ReadonlyMap<string, string>>;
}
