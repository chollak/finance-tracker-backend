import { randomBytes } from 'crypto';
import { DataSource } from 'typeorm';
import { SyncCounter } from '../domain/syncChanges';
import { serialTransaction } from '../../../shared/infrastructure/database/serialTransaction';

/** Tombstones are kept this long: a phone that has not synced for longer loads its copy again (`purged_seq`). */
export const TOMBSTONE_KEEP_DAYS = 90;

/** The one row of `sync_counter` (#480). */
export async function readSyncCounter(dataSource: DataSource): Promise<SyncCounter> {
  const [row] = await dataSource.query<Array<{ seq: number | string; purged_seq: number | string; epoch: string | number } | undefined>>(`SELECT "seq", "purged_seq", "epoch" FROM "sync_counter" WHERE "id" = 1`);
  if (!row) throw new Error('sync_counter has no row: the change numbers are not set up');
  return { seq: Number(row.seq), purgedSeq: Number(row.purged_seq), epoch: String(row.epoch) };
}

/**
 * Removes the tombstones older than 90 days, at the start of the server, and in the same transaction raises
 * `purged_seq` to the highest number among them: a phone whose cursor is below it has not seen a removal it can no
 * longer learn of, and loads its copy again (`reset`). Returns how many were removed.
 */
export async function purgeOldTombstones(dataSource: DataSource, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - TOMBSTONE_KEEP_DAYS * 24 * 60 * 60 * 1000);
  // As SQLite's datetime('now') writes it: UTC, «YYYY-MM-DD HH:MM:SS»
  const before = cutoff.toISOString().slice(0, 19).replace('T', ' ');
  return serialTransaction(dataSource, async manager => {
    const [{ count, highest }] = await manager.query<Array<{ count: number; highest: number | null }>>(
      `SELECT COUNT(*) AS "count", MAX("seq") AS "highest" FROM "sync_tombstones" WHERE "deleted_at" < ?`,
      [before]
    );
    if (Number(count) === 0) return 0;
    await manager.query(`DELETE FROM "sync_tombstones" WHERE "deleted_at" < ?`, [before]);
    await manager.query(`UPDATE "sync_counter" SET "purged_seq" = MAX("purged_seq", ?) WHERE "id" = 1`, [Number(highest)]);
    return Number(count);
  });
}

/**
 * A new random `epoch` (`npm run sync:new-epoch`): after the database is restored from a backup or moved, every phone
 * loads its copy again, even once the counter has caught up with its cursor. Returns the new epoch.
 */
export async function startNewEpoch(dataSource: DataSource): Promise<string> {
  const epoch = randomBytes(16).toString('hex');
  await dataSource.query(`UPDATE "sync_counter" SET "epoch" = ? WHERE "id" = 1`, [epoch]);
  const counter = await readSyncCounter(dataSource);
  if (counter.epoch !== epoch) throw new Error('The new epoch was not written');
  return epoch;
}
