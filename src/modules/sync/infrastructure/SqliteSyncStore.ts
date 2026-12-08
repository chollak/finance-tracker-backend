import { DataSource, In } from 'typeorm';
import { Transaction as TransactionEntity } from '../../../shared/infrastructure/database/entities/Transaction';
import { Account as AccountEntity } from '../../../shared/infrastructure/database/entities/Account';
import { AccountMove as AccountMoveEntity } from '../../../shared/infrastructure/database/entities/AccountMove';
import { Category as CategoryEntity } from '../../../shared/infrastructure/database/entities/Category';
import { SqliteAccountRepository, accountFromEntity } from '../../account/infrastructure/SqliteAccountRepository';
import { moveFromEntity } from '../../account/infrastructure/SqliteAccountMoveRepository';
import { categoryFromEntity } from '../../category/infrastructure/SqliteCategoryRepository';
import { SqliteTransactionRepository, transactionFromEntity } from '../../transaction/infrastructure/persistence/SqliteTransactionRepository';
import { SqliteUserSettingsRepository } from '../../user/infrastructure/persistence/SqliteUserSettingsRepository';
import { GetUserSettingsUseCase } from '../../user/application/userSettingsUseCases';
import { SqliteFxRateRepository } from '../../fx/infrastructure/SqliteFxRateRepository';
import { FxRateService } from '../../fx/application/fxRateService';
import { Account } from '../../account/domain/account';
import { Transaction } from '../../transaction/domain/transactionEntity';
import { UserSettings } from '../../user/domain/userSettings';
import { SyncChangesPage, SyncCounter, SyncEntity, SyncRecord } from '../domain/syncChanges';
import { SyncSnapshot, SyncStore, SyncUsdRate } from '../domain/syncStore';
import { readSyncCounter } from './syncCounter';

/** One change in the order of numbers: a row of a table, or a tombstone. */
interface ChangeRow {
  kind: 'row' | 'deleted';
  entity: SyncEntity;
  id: string;
  seq: number;
}

/** A record as the phone keeps it (ios-offline-sync.md, «Маршрут»): as the history sends it, without the parse. */
function syncRecordOf(entity: TransactionEntity): SyncRecord {
  const { originalText: _text, originalParsing: _parsing, userName: _name, deletedAt, clientId, ...record } = transactionFromEntity(entity);
  return {
    ...record,
    deletedAt: deletedAt ?? null,
    clientId: clientId ?? null,
    updatedAt: new Date(entity.updatedAt).toISOString(),
    seq: Number(entity.syncSeq),
  };
}

/** Promises that run one after another: two answers of sync would mix their BEGINs on the one connection. */
class Queue {
  private last: Promise<unknown> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.last.then(task, task);
    this.last = result.catch(() => undefined);
    return result;
  }
}

/**
 * Sync's reads over the connection that only reads (`createSyncReadDataSource`, #480). Each snapshot is one read
 * transaction — `BEGIN` takes SQLite's shared lock at the first read and keeps it to `COMMIT`, so everything read is
 * one state of the file — and one runs at a time. The repositories are the modules' own, built over this connection;
 * only their reading methods are called.
 */
export class SqliteSyncStore implements SyncStore {
  private queue = new Queue();
  private readonly reader: SyncSnapshot;

  constructor(private dataSource: DataSource) {
    this.reader = this.createReader();
  }

  snapshot<T>(read: (snapshot: SyncSnapshot) => Promise<T>): Promise<T> {
    return this.queue.run(async () => {
      const runner = this.dataSource.createQueryRunner();
      await runner.startTransaction();
      try {
        const result = await read(this.reader);
        await runner.commitTransaction();
        return result;
      } catch (error) {
        if (runner.isTransactionActive) await runner.rollbackTransaction().catch(() => undefined);
        throw error;
      } finally {
        await runner.release();
      }
    });
  }

  private createReader(): SyncSnapshot {
    const accounts = new SqliteAccountRepository(this.dataSource);
    const records = new SqliteTransactionRepository(this.dataSource);
    const settings = new GetUserSettingsUseCase(new SqliteUserSettingsRepository(this.dataSource));
    const settingsOf = async (userId: string): Promise<UserSettings> => {
      const result = await settings.execute({ userId });
      if (!result.success) throw result.error;
      return result.data;
    };
    // `info` reads the stored rates only: the client and `set` are never called inside a snapshot
    const rates = new FxRateService(
      new SqliteFxRateRepository(this.dataSource),
      { fetchUsdRate: async () => { throw new Error('No network inside a sync snapshot'); } },
      {
        get: async userId => {
          const own = await settingsOf(userId);
          return own.fxOwnRateMinor !== null && own.fxOwnSince ? { rateMinor: own.fxOwnRateMinor, since: own.fxOwnSince } : null;
        },
        set: async () => { throw new Error('A sync snapshot only reads'); },
      }
    );

    return {
      counter: (): Promise<SyncCounter> => readSyncCounter(this.dataSource),
      changes: (userId, since, upTo, limit) => this.changes(userId, since, upTo, limit),
      accounts: (userId): Promise<Account[]> => accounts.findByUserId(userId),
      balanceChanges: userId => accounts.balanceChanges(userId),
      recordsBetween: (userId, from, to): Promise<Transaction[]> => records.getByUserIdAndDateRange(userId, from, to),
      settings: settingsOf,
      usdRate: (userId): Promise<SyncUsdRate> => rates.info(userId),
    };
  }

  /**
   * The user's changes after `since` up to `upTo`, by number: which rows and tombstones (one query over the four tables'
   * `(owner, sync_seq)` indexes), then the rows themselves. Deleted and archived records come too: the copy keeps them.
   */
  private async changes(userId: string, since: number, upTo: number, limit: number): Promise<SyncChangesPage> {
    const range = `"sync_seq" > ? AND "sync_seq" <= ?`;
    const rows: ChangeRow[] = (await this.dataSource.query<ChangeRow[]>(
      `SELECT 'row' AS "kind", 'transaction' AS "entity", "id", "sync_seq" AS "seq" FROM "transactions" WHERE "userId" = ? AND ${range}
       UNION ALL SELECT 'row', 'account', "id", "sync_seq" FROM "accounts" WHERE "user_id" = ? AND ${range}
       UNION ALL SELECT 'row', 'move', "id", "sync_seq" FROM "account_moves" WHERE "user_id" = ? AND ${range}
       UNION ALL SELECT 'row', 'category', "id", "sync_seq" FROM "categories" WHERE "user_id" = ? AND ${range}
       UNION ALL SELECT 'deleted', "entity", "row_id", "seq" FROM "sync_tombstones" WHERE "user_id" = ? AND "seq" > ? AND "seq" <= ?
       ORDER BY "seq" LIMIT ?`,
      [...Array<Array<string | number>>(5).fill([userId, since, upTo]).flat(), limit + 1]
    )).map((row: ChangeRow) => ({ ...row, seq: Number(row.seq) }));

    const page = rows.slice(0, limit);
    const idsOf = (entity: SyncEntity) => page.filter(row => row.kind === 'row' && row.entity === entity).map(row => row.id);
    const bySeq = <T extends { seq: number }>(items: T[]) => items.sort((a, b) => a.seq - b.seq);

    const transactionIds = idsOf('transaction');
    const transactions = transactionIds.length === 0 ? [] : await this.dataSource.getRepository(TransactionEntity)
      .createQueryBuilder('transaction')
      .leftJoinAndSelect('transaction.categoryRef', 'category')
      .where('transaction.id IN (:...ids)', { ids: transactionIds })
      .getMany();
    const accounts = await this.rowsOf(AccountEntity, idsOf('account'));
    const moves = await this.rowsOf(AccountMoveEntity, idsOf('move'));
    const categories = await this.rowsOf(CategoryEntity, idsOf('category'));

    return {
      transactions: bySeq(transactions.map(syncRecordOf)),
      accounts: bySeq(accounts.map(entity => ({ ...accountFromEntity(entity), seq: Number(entity.syncSeq) }))),
      moves: bySeq(moves.map(entity => ({ ...moveFromEntity(entity), seq: Number(entity.syncSeq) }))),
      categories: bySeq(categories.map(entity => ({ ...categoryFromEntity(entity), seq: Number(entity.syncSeq) }))),
      deleted: page.filter(row => row.kind === 'deleted').map(({ entity, id, seq }) => ({ entity, id, seq })),
      lastSeq: page.length > 0 ? page[page.length - 1].seq : 0,
      hasMore: rows.length > limit,
    };
  }

  private async rowsOf<T extends AccountEntity | AccountMoveEntity | CategoryEntity>(
    entity: new () => T,
    ids: string[]
  ): Promise<T[]> {
    if (ids.length === 0) return [];
    return this.dataSource.getRepository<T>(entity).find({ where: { id: In(ids) } as never });
  }
}
