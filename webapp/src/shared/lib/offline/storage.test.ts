import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * #378: Dexie is about a quarter of the code the app started with, and Home's first paint does not need it — online the
 * app opens on the server's answers. So the device's storage loads Dexie on its first use, in its own piece, and the
 * start does not wait for it. A piece that does not load (a broken install) leaves the storage in memory, as a browser
 * without IndexedDB has it.
 */

type Row = Record<string, unknown>;

/** The rows each table keeps, by its key field. */
const dexie = { loaded: false, fail: false, rows: new Map<string, Map<string, Row>>() };

/** A Dexie of tables in memory; a fresh module for each test, so each test sees whether it was loaded. */
function fakeDexie() {
  dexie.loaded = true;
  if (dexie.fail) throw new TypeError('Failed to fetch dynamically imported module: /assets/dexieStorage-x.js');
  class Table {
    private readonly rows = new Map<string, Row>();
    private readonly key: string;
    constructor(key: string) {
      this.key = key;
    }
    async bulkPut(rows: Row[]) {
      for (const row of rows) this.rows.set(String(row[this.key]), row);
      dexie.rows.set(this.key, this.rows);
    }
    async put(row: Row) {
      await this.bulkPut([row]);
    }
    async bulkDelete(keys: string[]) {
      for (const key of keys) this.rows.delete(key);
    }
    async clear() {
      this.rows.clear();
    }
    where(field: string) {
      return { equals: (value: unknown) => ({ toArray: async () => [...this.rows.values()].filter((row) => row[field] === value) }) };
    }
  }
  class Dexie {
    version() {
      return {
        stores: (schema: Record<string, string>) => {
          for (const [table, spec] of Object.entries(schema)) {
            (this as unknown as Record<string, Table>)[table] = new Table(spec.split(',')[0].trim());
          }
        },
      };
    }
  }
  return { default: Dexie };
}

const row = (clientId: string) => ({ clientId, userId: 'u1', createdAt: 1, body: {} });

beforeEach(() => {
  vi.resetModules();
  dexie.loaded = false;
  dexie.fail = false;
  dexie.rows.clear();
  vi.doMock('dexie', fakeDexie);
  vi.stubGlobal('indexedDB', {});
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the device storage', () => {
  it('does not load Dexie with the app, nor when it is first named', async () => {
    const { offlineStorage } = await import('./storage');

    offlineStorage();

    expect(dexie.loaded).toBe(false);
  });

  it('loads Dexie on its first use and keeps the rows there', async () => {
    const { offlineStorage } = await import('./storage');

    await offlineStorage().putOutbox([row('a')]);

    expect(dexie.loaded).toBe(true);
    expect([...(dexie.rows.get('clientId')?.keys() ?? [])]).toEqual(['a']);
    expect((await offlineStorage().listOutbox('u1')).map((item) => item.clientId)).toEqual(['a']);
  });

  it('keeps the rows in memory for the session when Dexie does not load', async () => {
    dexie.fail = true;
    const { offlineStorage } = await import('./storage');

    await offlineStorage().putOutbox([row('a')]);

    expect((await offlineStorage().listOutbox('u1')).map((item) => item.clientId)).toEqual(['a']);
  });
});
