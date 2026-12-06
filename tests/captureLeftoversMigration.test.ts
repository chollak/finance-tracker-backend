import 'reflect-metadata';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DataSource } from 'typeorm';
import { createAppDataSource } from '../src/shared/infrastructure/database/database.config';
import { MIGRATIONS } from '../src/shared/infrastructure/database/migrations';
import { findSchemaDrift, runMigrationsWithBackup } from '../src/shared/infrastructure/database/migrationRunner';
import { findMissingSyncTriggers } from '../src/shared/infrastructure/database/syncTriggers';

/**
 * #440: `capture_leftovers` comes on a database that has data — the copy of a live one is checked the same way by the
 * coordinator before the PC is updated. Nothing of before changes, the schema matches the entities, the triggers of
 * the iOS copy (#480) stay, and `down()` gives back the schema of before.
 */
describe('migration CaptureLeftovers (#440)', () => {
  const MIGRATION = 'CaptureLeftovers1763100000000';
  let dir: string;
  const open: DataSource[] = [];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), '440-migration-'));
  });

  afterEach(async () => {
    for (const ds of open.splice(0)) if (ds.isInitialized) await ds.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function connect(file: string, migrations = MIGRATIONS): Promise<DataSource> {
    const ds = new DataSource({ type: 'sqlite', database: file, migrations, migrationsTableName: 'migrations' });
    open.push(ds);
    await ds.initialize();
    return ds;
  }

  /** Every migration before this one, and rows in the tables a phrase writes to. */
  async function databaseBefore(file: string): Promise<void> {
    const ds = await connect(file, MIGRATIONS.filter(migration => new migration().name !== MIGRATION));
    await ds.runMigrations({ transaction: 'each' });
    await ds.query(`INSERT INTO categories (id, user_id, type, name, name_key, color) VALUES ('cat-1', 'user-1', 'expense', 'Кафе', 'кафе', 'mint')`);
    await ds.query(`INSERT INTO accounts (id, user_id, name, kind, currency, opening_date) VALUES ('acc-1', 'user-1', 'Карта', 'card', 'UZS', '2026-10-01')`);
    await ds.query(
      `INSERT INTO transactions (id, amount_minor, type, description, date, userId, category_id, account_id, client_id, source)
       VALUES ('tx-1', 1700000, 'expense', 'метро', '2026-11-08', 'user-1', 'cat-1', 'acc-1', 'c-1', 'apple_pay')`
    );
    await ds.query(
      `INSERT INTO account_moves (id, user_id, kind, to_account_id, to_amount_minor, date) VALUES ('move-1', 'user-1', 'adjustment', 'acc-1', 500, '2026-11-02')`
    );
    await ds.destroy();
  }

  const schemaOf = (ds: DataSource) =>
    ds.query(`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`);
  const rowsOf = async (ds: DataSource) => ({
    transactions: await ds.query(`SELECT * FROM transactions ORDER BY id`),
    moves: await ds.query(`SELECT * FROM account_moves ORDER BY id`),
    counter: await ds.query(`SELECT * FROM sync_counter`),
  });

  it('adds the table and its index, keeps every row, and leaves no drift', async () => {
    const file = path.join(dir, 'before.sqlite');
    await databaseBefore(file);
    const before = await connect(file);
    const rowsBefore = await rowsOf(before);
    await before.destroy();

    const ds = createAppDataSource(file);
    open.push(ds);
    await ds.initialize();
    const result = await runMigrationsWithBackup(ds, file, path.join(dir, 'backups'));

    expect(result.applied).toEqual([MIGRATION]);
    expect(await rowsOf(ds)).toEqual(rowsBefore);
    expect(await ds.query(`SELECT COUNT(*) AS n FROM capture_leftovers`)).toEqual([{ n: 0 }]);
    expect(await findSchemaDrift(ds)).toEqual([]);
    expect(await findMissingSyncTriggers(ds)).toEqual([]);
    // One phrase of a user, once
    const insert = (userId: string) =>
      ds.query(`INSERT INTO capture_leftovers (user_id, client_id, not_written, without_amount) VALUES (?, 'c-2', '[]', '[]')`, [userId]);
    await insert('user-1');
    await insert('user-2');
    await expect(insert('user-1')).rejects.toThrow(/UNIQUE/);
  });

  it('down() gives back the schema of before, rows intact', async () => {
    const file = path.join(dir, 'down.sqlite');
    await databaseBefore(file);
    const before = await connect(file);
    const schemaBefore = await schemaOf(before);
    const rowsBefore = await rowsOf(before);
    await before.destroy();

    const ds = await connect(file);
    await ds.runMigrations({ transaction: 'each' });
    await ds.undoLastMigration({ transaction: 'each' });

    expect(await schemaOf(ds)).toEqual(schemaBefore);
    expect(await rowsOf(ds)).toEqual(rowsBefore);
  });
});
