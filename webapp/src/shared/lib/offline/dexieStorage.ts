import Dexie, { type Table } from 'dexie';
import type { OfflineStorage, OutboxRow, SavedReadRow } from './storage';

/**
 * The device's storage in IndexedDB (FT-129), in its own piece of the build (#378): `storage.ts` loads it on first use,
 * so the app starts without Dexie.
 */

class OfflineDatabase extends Dexie {
  outbox!: Table<OutboxRow, string>;
  reads!: Table<SavedReadRow, string>;

  constructor() {
    // Not the IndexedDB of the old guest mode (FT-128 removed it; its records stay where they were). The name is from
    // before Kapelka (FT-168) and stays: a new name opens an empty database, and the queue of unsent records is lost
    super('daftar-offline');
    this.version(1).stores({ outbox: 'clientId, userId, createdAt', reads: 'hash, userId' });
  }
}

/**
 * IndexedDB, and `memory` beside it: a write the browser refuses (private mode, quota) is still known for the session,
 * and a read that fails answers what this session knows.
 */
export function dexieOfflineStorage(memory: OfflineStorage): OfflineStorage {
  const db = new OfflineDatabase();
  const attempt = async <T>(work: () => Promise<T>, fallback: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch {
      return fallback();
    }
  };
  return {
    async putOutbox(rows) {
      await memory.putOutbox(rows);
      await attempt(async () => void (await db.outbox.bulkPut(rows)), async () => undefined);
    },
    listOutbox: (userId) => attempt(() => db.outbox.where('userId').equals(userId).toArray(), () => memory.listOutbox(userId)),
    async deleteOutbox(clientIds) {
      await memory.deleteOutbox(clientIds);
      await attempt(() => db.outbox.bulkDelete(clientIds), async () => undefined);
    },
    async putRead(row) {
      await memory.putRead(row);
      await attempt(async () => void (await db.reads.put(row)), async () => undefined);
    },
    listReads: (userId) => attempt(() => db.reads.where('userId').equals(userId).toArray(), () => memory.listReads(userId)),
    async clearReads() {
      await memory.clearReads();
      await attempt(() => db.reads.clear(), async () => undefined);
    },
  };
}
