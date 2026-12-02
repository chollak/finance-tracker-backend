import { Account } from '../../account/domain/account';
import { Transaction } from '../../transaction/domain/transactionEntity';
import { UserSettings } from '../../user/domain/userSettings';
import { SyncChangesPage, SyncCounter } from './syncChanges';

/** The USD rate as `GET /api/rates/usd` answers it (FT-102). */
export interface SyncUsdRate {
  effective: { rateMinor: number; source: 'cbu' | 'own'; date: string } | null;
  cbu: { rateMinor: number; date: string; fetchedAt: string } | null;
  own: { rateMinor: number; since: string } | null;
}

/**
 * What `GET /api/sync` reads inside one snapshot of the database. Only reads: nothing here creates what is missing, and
 * nothing goes to the network.
 */
export interface SyncSnapshot {
  counter(): Promise<SyncCounter>;
  /** The user's changes with `since < number ≤ upTo`, by number, at most `limit`. */
  changes(userId: string, since: number, upTo: number, limit: number): Promise<SyncChangesPage>;
  /** All of the user's accounts, hidden too — without creating «Карта». */
  accounts(userId: string): Promise<Account[]>;
  /** Each account's change since its opening (`AccountRepository.balanceChanges`). */
  balanceChanges(userId: string): Promise<Map<string, number>>;
  /** Not archived, not deleted records of the user dated from `from` to `to`. */
  recordsBetween(userId: string, from: string, to: string): Promise<Transaction[]>;
  settings(userId: string): Promise<UserSettings>;
  usdRate(userId: string): Promise<SyncUsdRate>;
}

/**
 * Reads of sync, one at a time, each inside one read transaction of the connection that only reads (#480): all a
 * snapshot reads is one state of the database, and a write of the app is either all in it or not at all.
 */
export interface SyncStore {
  snapshot<T>(read: (snapshot: SyncSnapshot) => Promise<T>): Promise<T>;
}

/**
 * What must exist before the snapshot, made through the app's connection: «Карта» of a user without accounts and the
 * starter categories missing (`AccountBook.listForUser`, `CategoryCatalog.listForUser`). Inside the snapshot they could
 * not be made — its connection cannot write.
 */
export type SyncPreparation = (userId: string) => Promise<void>;
