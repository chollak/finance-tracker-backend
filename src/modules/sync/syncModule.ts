import { DataSource } from 'typeorm';
import { AppDataSource, SyncReadDataSource } from '../../shared/infrastructure/database/database.config';
import { GetSyncChangesUseCase } from './application/getSyncChanges';
import { SyncPreparation, SyncStore } from './domain/syncStore';
import { SqliteSyncStore } from './infrastructure/SqliteSyncStore';
import { purgeOldTombstones } from './infrastructure/syncCounter';

/** The app's lists that create what is missing on read: «Карта» (FT-140) and the starter categories (FT-099). */
export interface SyncSources {
  accounts: { listForUser(userId: string): Promise<unknown> };
  categories: { listForUser(userId: string): Promise<unknown> };
}

/**
 * The iOS app's copy (#480): `GET /api/sync` reads the changes after the phone's cursor through the connection that only
 * reads (`SyncReadDataSource`, opened by `initializeDatabases` after the app's); the start removes tombstones older
 * than 90 days through the app's connection.
 */
export class SyncModule {
  private changes: GetSyncChangesUseCase;

  constructor(store: SyncStore, prepare: SyncPreparation, private appDataSource: DataSource = AppDataSource) {
    this.changes = new GetSyncChangesUseCase(store, prepare);
  }

  static create(sources: SyncSources, readDataSource: DataSource = SyncReadDataSource, appDataSource: DataSource = AppDataSource): SyncModule {
    return new SyncModule(new SqliteSyncStore(readDataSource), SyncModule.preparation(sources), appDataSource);
  }

  /** Before the snapshot, through the app's connection: one read of each list, which makes what a new user lacks. */
  static preparation(sources: SyncSources): SyncPreparation {
    return async userId => {
      await sources.accounts.listForUser(userId);
      await sources.categories.listForUser(userId);
    };
  }

  getChangesUseCase(): GetSyncChangesUseCase {
    return this.changes;
  }

  /** At the start, after the migrations: tombstones older than 90 days go, `purged_seq` rises to the last of them. */
  purgeOldTombstones(now: Date = new Date()): Promise<number> {
    return purgeOldTombstones(this.appDataSource, now);
  }
}
