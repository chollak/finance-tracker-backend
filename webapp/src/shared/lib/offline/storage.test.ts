import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * #378, the review of #607: the outbox is the path of a record written without a connection, so Dexie is a part of the
 * app itself, never a piece loaded later. A piece that did not load would leave a record in memory only, under the
 * toast «Записано на этом устройстве», and lose it with the app. These tests keep Dexie static: it is loaded with the
 * storage module, and a record goes straight into IndexedDB's outbox, without a lazy layer before it.
 */

type Row = Record<string, unknown>;

/** The rows each table keeps, by its key field. */
const dexie = { loaded: false, rows: new Map<string, Map<string, Row>>() };

/** A Dexie of tables in memory; a fresh module for each test, so each test sees whether it was loaded. */
function fakeDexie() {
  dexie.loaded = true;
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
  dexie.rows.clear();
  vi.doMock('dexie', fakeDexie);
  vi.stubGlobal('indexedDB', {});
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the device storage', () => {
  it('loads Dexie with its module, not on first use', async () => {
    await import('./storage');

    expect(dexie.loaded).toBe(true);
  });

  it('writes a record of the outbox into IndexedDB at once', async () => {
    const { offlineStorage } = await import('./storage');

    await offlineStorage().putOutbox([row('a')]);

    expect([...(dexie.rows.get('clientId')?.keys() ?? [])]).toEqual(['a']);
    expect((await offlineStorage().listOutbox('u1')).map((item) => item.clientId)).toEqual(['a']);
  });
});
