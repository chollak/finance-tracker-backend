/**
 * What the device keeps for the offline mode (FT-129): the outbox of records written without a connection and the
 * last answers of the reads Home and the accounts need. In the browser it is IndexedDB through Dexie; without IndexedDB
 * (tests, storage blocked) it lives in memory for the session — the app still works, it just forgets on reload.
 */

/** One record waiting to be sent, with the client id (FT-106) it will be sent with. */
export interface OutboxRow<T = unknown> {
  clientId: string;
  userId: string;
  /** When it was written, ms; the outbox sends oldest first. */
  createdAt: number;
  body: T;
  /**
   * Taken back («Отменить») while it was being sent: the screens no longer show it, and it stays here until its sender
   * knows the server does not keep it — sent again with the same client id and deleted there.
   */
  cancelled?: boolean;
}

/** The last answer of a read: its TanStack key, the user it belongs to and when it was read. */
export interface SavedReadRow {
  /** The key as JSON: one row per read. */
  hash: string;
  userId: string;
  queryKey: readonly unknown[];
  data: unknown;
  /** When the server answered, ms. */
  updatedAt: number;
}

export interface OfflineStorage {
  putOutbox(rows: OutboxRow[]): Promise<void>;
  listOutbox(userId: string): Promise<OutboxRow[]>;
  deleteOutbox(clientIds: string[]): Promise<void>;
  putRead(row: SavedReadRow): Promise<void>;
  listReads(userId: string): Promise<SavedReadRow[]>;
  clearReads(): Promise<void>;
}

export function memoryOfflineStorage(): OfflineStorage {
  const outbox = new Map<string, OutboxRow>();
  const reads = new Map<string, SavedReadRow>();
  return {
    async putOutbox(rows) {
      for (const row of rows) outbox.set(row.clientId, row);
    },
    async listOutbox(userId) {
      return [...outbox.values()].filter((row) => row.userId === userId);
    },
    async deleteOutbox(clientIds) {
      for (const clientId of clientIds) outbox.delete(clientId);
    },
    async putRead(row) {
      reads.set(row.hash, row);
    },
    async listReads(userId) {
      return [...reads.values()].filter((row) => row.userId === userId);
    },
    async clearReads() {
      reads.clear();
    },
  };
}

/** Dexie's piece (#378): loaded on the storage's first use, not with the app — online, Home opens without it. */
const loadDexieStorage = () => import('./dexieStorage');

/**
 * IndexedDB through Dexie, loaded on the first call; every call waits for that same load. A piece that does not load
 * (a broken install) leaves the storage in memory for the session, as a browser without IndexedDB has it.
 */
function lazyDexieStorage(): OfflineStorage {
  let loading: Promise<OfflineStorage> | null = null;
  const storage = (): Promise<OfflineStorage> => {
    loading ??= loadDexieStorage().then(
      (module) => module.dexieOfflineStorage(memoryOfflineStorage()),
      () => memoryOfflineStorage(),
    );
    return loading;
  };
  return {
    putOutbox: async (rows) => (await storage()).putOutbox(rows),
    listOutbox: async (userId) => (await storage()).listOutbox(userId),
    deleteOutbox: async (clientIds) => (await storage()).deleteOutbox(clientIds),
    putRead: async (row) => (await storage()).putRead(row),
    listReads: async (userId) => (await storage()).listReads(userId),
    clearReads: async () => (await storage()).clearReads(),
  };
}

let current: OfflineStorage | null = null;

/** The device's storage: IndexedDB in the browser, memory where there is none. */
export function offlineStorage(): OfflineStorage {
  if (!current) current = typeof indexedDB === 'undefined' ? memoryOfflineStorage() : lazyDexieStorage();
  return current;
}

/** Tests put a fresh storage in place. */
export function setOfflineStorage(storage: OfflineStorage): void {
  current = storage;
}
