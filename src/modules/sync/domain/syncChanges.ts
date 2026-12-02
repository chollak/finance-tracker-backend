import { Account } from '../../account/domain/account';
import { AccountMove } from '../../account/domain/accountMove';
import { Category } from '../../category/domain/category';
import { Transaction } from '../../transaction/domain/transactionEntity';

/**
 * The iOS app's copy and how changes reach it (#480; the contract: docs/knowledge-base/07-data-flow/ios-offline-sync.md,
 * section 2). Every write to a record, an account, a move or a category gets the next number of one counter of the
 * database; the phone asks for what came after the number it has.
 */

/** `sync_counter`: the last number given, the highest number of a tombstone removed, and the id of this database. */
export interface SyncCounter {
  seq: number;
  purgedSeq: number;
  epoch: string;
}

export type SyncEntity = 'transaction' | 'account' | 'move' | 'category';

/** A record as the phone keeps it: as in the history, plus what the copy needs; no `originalText`, no `originalParsing`. */
export type SyncRecord = Omit<Transaction, 'originalText' | 'originalParsing' | 'userName' | 'deletedAt' | 'clientId'> & {
  deletedAt: string | null;
  clientId: string | null;
  updatedAt: string;
  seq: number;
};

export type SyncAccount = Account & { seq: number };
export type SyncMove = AccountMove & { seq: number };
export type SyncCategory = Category & { seq: number };

/** A row removed for good: its tombstone (`sync_tombstones`). */
export interface SyncDeleted {
  entity: SyncEntity;
  id: string;
  seq: number;
}

/** The changes of one page: at most `limit` of them, by number; `hasMore` when more wait after the last. */
export interface SyncChangesPage {
  transactions: SyncRecord[];
  accounts: SyncAccount[];
  moves: SyncMove[];
  categories: SyncCategory[];
  deleted: SyncDeleted[];
  /** The number of the last change of the page; 0 when it has none. */
  lastSeq: number;
  hasMore: boolean;
}

/**
 * Whether the phone must throw its copy away and load everything again (ios-offline-sync.md, «Маршрут»): only for a
 * cursor past 0, and when the database cannot answer from it — a tombstone after it is already removed, the database
 * is older than the copy (a backup), or it is another database (restored, moved) whatever the numbers say. A cursor
 * without an epoch does not know its database: one full load mends that, where a 400 would leave the phone without
 * sync until the app is updated.
 */
export function needsReset(since: number, epoch: string | undefined, counter: SyncCounter): boolean {
  if (since === 0) return false;
  return since < counter.purgedSeq || since > counter.seq || !epoch || epoch !== counter.epoch;
}
