import 'reflect-metadata';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DataSource } from 'typeorm';
import {
  createAppDataSource,
  initializeDatabase,
} from '../src/shared/infrastructure/database/database.config';
import { SYNC_TRIGGER_NAMES } from '../src/shared/infrastructure/database/syncTriggers';
import { BASELINE_TABLES, baselineColumns } from '../src/shared/infrastructure/database/migrations/1760600000000-Baseline';
import { MIGRATIONS } from '../src/shared/infrastructure/database/migrations';
import {
  backupDatabaseFile,
  findSchemaDrift,
  runMigrationsWithBackup,
} from '../src/shared/infrastructure/database/migrationRunner';

/**
 * Runs against real SQLite files in a temp directory: the point is to prove that the baseline
 * matches what `synchronize` used to create, and that existing databases keep their data.
 */
describe('database migrations (FT-090)', () => {
  let dir: string;
  const open: DataSource[] = [];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft090-'));
  });

  afterEach(async () => {
    for (const ds of open.splice(0)) {
      if (ds.isInitialized) await ds.destroy();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function appDataSource(file: string): Promise<DataSource> {
    const ds = createAppDataSource(file);
    open.push(ds);
    await ds.initialize();
    return ds;
  }

  const ALL_MIGRATIONS = MIGRATIONS.map(migration => new migration().name);

  /**
   * A database the way the app created it before FT-090: `synchronize`, no migrations table. The baseline
   * SQL is exactly what `synchronize` produced for the entities of that time.
   */
  async function legacyDatabase(file: string): Promise<void> {
    const ds = new DataSource({ type: 'sqlite', database: file });
    await ds.initialize();
    for (const sql of BASELINE_TABLES) await ds.query(sql);
    await ds.query(
      `INSERT INTO transactions (id, amount, type, description, date, userId, category)
       VALUES ('tx-1', 25000, 'expense', 'Кофе', '2026-10-14', 'user-1', 'coffee')`
    );
    await ds.destroy();
  }

  const tables = async (ds: DataSource) =>
    (await ds.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")).map((row: { name: string }) => row.name);

  it('creates the full schema on a fresh database, matching the entities exactly', async () => {
    const file = path.join(dir, 'fresh.sqlite');
    const ds = await appDataSource(file);

    const result = await runMigrationsWithBackup(ds, file, path.join(dir, 'backups'));

    expect(result.applied).toEqual(ALL_MIGRATIONS);
    expect(await tables(ds)).toEqual(expect.arrayContaining([
      'budgets', 'debt_payments', 'debts', 'migrations', 'subscriptions', 'transactions', 'usage_limits', 'users',
    ]));
    expect(await findSchemaDrift(ds)).toEqual([]);
  });

  it('adopts a database created by synchronize without touching its data, after a backup', async () => {
    const file = path.join(dir, 'legacy.sqlite');
    await legacyDatabase(file);
    const ds = await appDataSource(file);

    const result = await runMigrationsWithBackup(ds, file, path.join(dir, 'backups'));

    expect(result.applied).toEqual(ALL_MIGRATIONS);
    expect(result.backupPath).toBeDefined();
    expect(fs.existsSync(result.backupPath!)).toBe(true);
    expect(await ds.query('SELECT id, description FROM transactions')).toEqual([{ id: 'tx-1', description: 'Кофе' }]);
    expect(await findSchemaDrift(ds)).toEqual([]);

    const backup = new DataSource({ type: 'sqlite', database: result.backupPath! });
    open.push(backup);
    await backup.initialize();
    expect(await backup.query('SELECT id FROM transactions')).toEqual([{ id: 'tx-1' }]);
  });

  it('refuses to adopt a database whose tables miss baseline columns, and changes nothing', async () => {
    const file = path.join(dir, 'old.sqlite');
    const old = new DataSource({ type: 'sqlite', database: file });
    await old.initialize();
    await old.query(
      `CREATE TABLE "transactions" ("id" varchar PRIMARY KEY NOT NULL, "amount" decimal(10,2) NOT NULL, "type" varchar NOT NULL,
        "description" varchar NOT NULL, "date" date NOT NULL, "userId" varchar NOT NULL, "category" varchar)`
    );
    await old.query(`INSERT INTO transactions (id, amount, type, description, date, userId) VALUES ('tx-1', 1, 'expense', 'x', '2026-10-14', 'u')`);
    await old.destroy();
    const ds = await appDataSource(file);

    await expect(runMigrationsWithBackup(ds, file, path.join(dir, 'backups'))).rejects.toThrow(/semanticType, needsReview/);

    expect(await ds.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'")).toEqual([]);
    expect(await ds.query('SELECT id FROM transactions')).toEqual([{ id: 'tx-1' }]);
    expect(fs.readdirSync(path.join(dir, 'backups'))).toHaveLength(1);
  });

  it('does nothing and takes no backup when no migration is pending', async () => {
    const file = path.join(dir, 'current.sqlite');
    const ds = await appDataSource(file);
    await runMigrationsWithBackup(ds, file, path.join(dir, 'backups'));

    const second = await runMigrationsWithBackup(ds, file, path.join(dir, 'backups'));

    expect(second).toEqual({ applied: [] });
    // A brand-new database has nothing to lose, and the second run has nothing to apply.
    const backups = path.join(dir, 'backups');
    expect(fs.existsSync(backups) ? fs.readdirSync(backups) : []).toHaveLength(0);
  });

  it('reports drift when the database no longer matches the entities', async () => {
    const file = path.join(dir, 'drift.sqlite');
    const ds = await appDataSource(file);
    await runMigrationsWithBackup(ds, file, path.join(dir, 'backups'));

    await ds.query('ALTER TABLE transactions ADD COLUMN "handMade" varchar');

    expect((await findSchemaDrift(ds)).length).toBeGreaterThan(0);
  });

  it('reverts every later migration step by step, then refuses to revert the baseline', async () => {
    const file = path.join(dir, 'revert.sqlite');
    await legacyDatabase(file);
    const ds = await appDataSource(file);
    await runMigrationsWithBackup(ds, file, path.join(dir, 'backups'));

    for (let i = ALL_MIGRATIONS.length - 1; i > 0; i -= 1) {
      await ds.undoLastMigration({ transaction: 'each' });
    }

    // Back at the baseline schema, with the row intact
    expect(await ds.query('SELECT id, amount, description FROM transactions')).toEqual([
      { id: 'tx-1', amount: 25000, description: 'Кофе' },
    ]);
    await expect(ds.undoLastMigration()).rejects.toThrow(/cannot be reverted/);
  });

  it('will not revert FT-103 while dollar records exist, and changes nothing', async () => {
    const file = path.join(dir, 'usd.sqlite');
    await legacyDatabase(file);
    const ds = await appDataSource(file);
    await runMigrationsWithBackup(ds, file, path.join(dir, 'backups'));
    await ds.query(`UPDATE transactions SET currency = 'USD'`);

    // Undo everything after FT-103, then FT-103 itself is refused
    while ((await ds.query(`SELECT name FROM migrations ORDER BY id DESC LIMIT 1`))[0].name !== 'RecordCurrencySource1761200000000') {
      await ds.undoLastMigration({ transaction: 'each' });
    }
    await expect(ds.undoLastMigration({ transaction: 'each' })).rejects.toThrow(/in dollars/);
    expect(await ds.query(`SELECT currency FROM transactions`)).toEqual([{ currency: 'USD' }]);
  });

  it('reads the baseline column list from its own SQL', () => {
    const columns = baselineColumns();
    expect(Object.keys(columns).sort()).toEqual(['budgets', 'debt_payments', 'debts', 'subscriptions', 'transactions', 'usage_limits', 'users']);
    expect(columns.transactions).toEqual(expect.arrayContaining(['id', 'amount', 'semanticType', 'needsReview', 'category', 'splitGroupId']));
    expect(columns.transactions).toHaveLength(20);
  });

  it('names backups by time and never overwrites an earlier one', () => {
    const file = path.join(dir, 'db.sqlite');
    fs.writeFileSync(file, 'data');
    const now = new Date(2026, 9, 16, 17, 30, 5);

    const first = backupDatabaseFile(file, path.join(dir, 'backups'), now);
    const second = backupDatabaseFile(file, path.join(dir, 'backups'), now);

    expect(path.basename(first)).toBe('database-20261016-173005.sqlite');
    expect(second).not.toBe(first);
    expect(fs.readFileSync(second, 'utf8')).toBe('data');
  });

  /**
   * #480: change numbers for the iOS app's copy (ios-offline-sync.md, section 2, «Миграция»). A database of the day
   * before has rows in the four tables; the migration numbers them across the tables, then creates the triggers.
   */
  describe('journal (#827)', () => {
    it('the app opens the file in WAL with synchronous NORMAL', async () => {
      const file = path.join(dir, 'wal.sqlite');
      const ds = createAppDataSource(file);
      open.push(ds);

      await initializeDatabase(ds, file, path.join(dir, 'backups'));

      expect(await ds.query('PRAGMA journal_mode')).toEqual([{ journal_mode: 'wal' }]);
      // 1 = NORMAL (2 = FULL, the default)
      expect(await ds.query('PRAGMA synchronous')).toEqual([{ synchronous: 1 }]);
      expect(await ds.query('PRAGMA foreign_keys')).toEqual([{ foreign_keys: 1 }]);
      // The mode is kept in the file: a plain connection opens it in WAL too
      const plain = new DataSource({ type: 'sqlite', database: file });
      open.push(plain);
      await plain.initialize();
      expect(await plain.query('PRAGMA journal_mode')).toEqual([{ journal_mode: 'wal' }]);
    });

    it('the copy before a migration has the commits still in -wal', async () => {
      const file = path.join(dir, 'pending.sqlite');
      await legacyDatabase(file);
      const writer = new DataSource({ type: 'sqlite', database: file, enableWAL: true });
      open.push(writer);
      await writer.initialize();
      await writer.query('PRAGMA wal_autocheckpoint = 0');
      await writer.query(
        `INSERT INTO transactions (id, amount, type, description, date, userId, category)
         VALUES ('tx-2', 1000, 'expense', 'Чай', '2026-10-15', 'user-1', 'coffee')`
      );
      expect(fs.statSync(`${file}-wal`).size).toBeGreaterThan(0);
      const ds = await appDataSource(file);

      const result = await runMigrationsWithBackup(ds, file, path.join(dir, 'backups'));

      const backup = new DataSource({ type: 'sqlite', database: result.backupPath! });
      open.push(backup);
      await backup.initialize();
      expect(await backup.query('SELECT id FROM transactions ORDER BY id')).toEqual([{ id: 'tx-1' }, { id: 'tx-2' }]);
    });
  });

  describe('change numbers (#480)', () => {
    const SYNC_MIGRATION = 'SyncSeq1762900000000';
    const SYNC_TABLES = ['transactions', 'accounts', 'account_moves', 'categories'];
    const ENTITIES: Record<string, string> = { transactions: 'transaction', accounts: 'account', account_moves: 'move', categories: 'category' };

    async function databaseBeforeSync(file: string): Promise<void> {
      const ds = new DataSource({
        type: 'sqlite',
        database: file,
        migrations: MIGRATIONS.filter(migration => new migration().name !== SYNC_MIGRATION),
        migrationsTableName: 'migrations',
      });
      await ds.initialize();
      await ds.runMigrations({ transaction: 'each' });
      for (const [id, user] of [['cat-1', 'user-1'], ['cat-2', 'user-2']]) {
        await ds.query(
          `INSERT INTO categories (id, user_id, type, name, name_key, color) VALUES (?, ?, 'expense', 'Кафе', 'кафе', 'mint')`,
          [id, user]
        );
      }
      for (const [id, user] of [['acc-1', 'user-1'], ['acc-2', 'user-2']]) {
        await ds.query(
          `INSERT INTO accounts (id, user_id, name, kind, currency, opening_date) VALUES (?, ?, 'Карта', 'card', 'UZS', '2026-10-01')`,
          [id, user]
        );
      }
      for (const [id, user, amount] of [['tx-1', 'user-1', 2500000], ['tx-2', 'user-2', 100], ['tx-3', 'user-1', 700]]) {
        await ds.query(
          `INSERT INTO transactions (id, amount_minor, type, description, date, userId, category_id, account_id)
           VALUES (?, ?, 'expense', 'кофе', '2026-11-01', ?, 'cat-1', 'acc-1')`,
          [id, amount, user]
        );
      }
      await ds.query(
        `INSERT INTO account_moves (id, user_id, kind, to_account_id, to_amount_minor, date)
         VALUES ('move-1', 'user-1', 'adjustment', 'acc-1', 500, '2026-11-02')`
      );
      await ds.destroy();
    }

    const schemaOf = async (ds: DataSource) =>
      ds.query(`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`);
    const triggersOf = async (ds: DataSource): Promise<string[]> =>
      (await ds.query(`SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name`)).map((row: { name: string }) => row.name);
    const counterOf = async (ds: DataSource) => (await ds.query(`SELECT seq, purged_seq, epoch FROM sync_counter`))[0];
    const numbersOf = async (ds: DataSource): Promise<number[]> => {
      const numbers: number[] = [];
      for (const table of SYNC_TABLES) {
        numbers.push(...(await ds.query(`SELECT sync_seq FROM "${table}"`)).map((row: { sync_seq: number }) => row.sync_seq));
      }
      return numbers.sort((a, b) => a - b);
    };

    it('numbers every row once across the four tables, sets the counter to the last number, then makes the triggers', async () => {
      const file = path.join(dir, 'before-sync.sqlite');
      await databaseBeforeSync(file);
      const ds = await appDataSource(file);

      const result = await runMigrationsWithBackup(ds, file, path.join(dir, 'backups'));

      expect(result.applied).toEqual([SYNC_MIGRATION]);
      // 2 categories, 2 accounts, 3 records, 1 move: 1…8, none twice
      expect(await numbersOf(ds)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      // Triggers made before the numbering would have counted its UPDATEs too
      expect(await counterOf(ds)).toEqual({ seq: 8, purged_seq: 0, epoch: expect.stringMatching(/^[0-9a-f]{32}$/) });
      expect(await triggersOf(ds)).toEqual([...SYNC_TRIGGER_NAMES].sort());
      expect(await ds.query(`SELECT COUNT(*) AS n FROM sync_tombstones`)).toEqual([{ n: 0 }]);
      // The data stays as it was
      expect(await ds.query(`SELECT id, amount_minor, userId, description FROM transactions ORDER BY id`)).toEqual([
        { id: 'tx-1', amount_minor: 2500000, userId: 'user-1', description: 'кофе' },
        { id: 'tx-2', amount_minor: 100, userId: 'user-2', description: 'кофе' },
        { id: 'tx-3', amount_minor: 700, userId: 'user-1', description: 'кофе' },
      ]);
      expect(await findSchemaDrift(ds)).toEqual([]);
    });

    it('down() gives back the schema of before, rows intact', async () => {
      const file = path.join(dir, 'down-sync.sqlite');
      await databaseBeforeSync(file);
      const before = new DataSource({ type: 'sqlite', database: file });
      await before.initialize();
      const schemaBefore = await schemaOf(before);
      const rowsBefore = await before.query(`SELECT * FROM transactions ORDER BY id`);
      await before.destroy();
      const ds = await appDataSource(file);
      await runMigrationsWithBackup(ds, file, path.join(dir, 'backups'));

      await ds.undoLastMigration({ transaction: 'each' });

      expect(await schemaOf(ds)).toEqual(schemaBefore);
      expect(await ds.query(`SELECT * FROM transactions ORDER BY id`)).toEqual(rowsBefore);
    });

    it('after all migrations the twelve triggers are there, and every write to each table moves the counter', async () => {
      const file = path.join(dir, 'triggers.sqlite');
      const ds = await appDataSource(file);
      await runMigrationsWithBackup(ds, file, path.join(dir, 'backups'));
      expect(await triggersOf(ds)).toEqual([...SYNC_TRIGGER_NAMES].sort());

      const writes: Record<string, { insert: string; update: string }> = {
        categories: {
          insert: `INSERT INTO categories (id, user_id, type, name, name_key, color) VALUES ('row-1', 'user-1', 'expense', 'Кафе', 'кафе', 'mint')`,
          update: `UPDATE categories SET name = 'Кофе' WHERE id = 'row-1'`,
        },
        accounts: {
          insert: `INSERT INTO accounts (id, user_id, name, kind, currency, opening_date) VALUES ('row-1', 'user-1', 'Карта', 'card', 'UZS', '2026-10-01')`,
          update: `UPDATE accounts SET is_hidden = 1 WHERE id = 'row-1'`,
        },
        transactions: {
          insert: `INSERT INTO transactions (id, amount_minor, type, description, date, userId, category_id, account_id)
                   VALUES ('row-1', 100, 'expense', 'кофе', '2026-11-01', 'user-1', 'c', 'a')`,
          update: `UPDATE transactions SET deleted_at = datetime('now') WHERE id = 'row-1'`,
        },
        account_moves: {
          insert: `INSERT INTO account_moves (id, user_id, kind, to_account_id, to_amount_minor, date) VALUES ('row-1', 'user-1', 'adjustment', 'a', 5, '2026-11-02')`,
          update: `UPDATE account_moves SET note = 'x' WHERE id = 'row-1'`,
        },
      };

      for (const table of SYNC_TABLES) {
        const start: number = (await counterOf(ds)).seq;
        const rowNumber = async () => (await ds.query(`SELECT sync_seq FROM "${table}" WHERE id = 'row-1'`))[0]?.sync_seq;

        await ds.query(writes[table].insert);
        expect([table, (await counterOf(ds)).seq, await rowNumber()]).toEqual([table, start + 1, start + 1]);
        await ds.query(writes[table].update);
        expect([table, (await counterOf(ds)).seq, await rowNumber()]).toEqual([table, start + 2, start + 2]);
        await ds.query(`DELETE FROM "${table}" WHERE id = 'row-1'`);
        expect([table, (await counterOf(ds)).seq]).toEqual([table, start + 3]);
        expect(await ds.query(`SELECT seq, user_id, entity, row_id FROM sync_tombstones WHERE seq = ?`, [start + 3])).toEqual([
          { seq: start + 3, user_id: 'user-1', entity: ENTITIES[table], row_id: 'row-1' },
        ]);
      }
    });

    it('a table rebuilt without its triggers stops the start, naming the missing ones', async () => {
      const file = path.join(dir, 'rebuilt.sqlite');
      const ds = await appDataSource(file);
      await runMigrationsWithBackup(ds, file, path.join(dir, 'backups'));
      // A rebuild as the project's migrations do it: DROP TABLE takes the table's triggers with it
      await ds.query(`CREATE TABLE "temporary_categories" AS SELECT * FROM "categories"`);
      await ds.query(`DROP TABLE "categories"`);
      await ds.query(`ALTER TABLE "temporary_categories" RENAME TO "categories"`);

      await expect(initializeDatabase(ds, file, path.join(dir, 'backups'))).rejects.toThrow(
        /categories_sync_insert, categories_sync_update, categories_sync_delete/
      );
    });

    it('starts on a new database once all twelve are there', async () => {
      const file = path.join(dir, 'start.sqlite');
      const ds = createAppDataSource(file);
      open.push(ds);

      await expect(initializeDatabase(ds, file, path.join(dir, 'backups'))).resolves.toBe(ds);
      expect(await triggersOf(ds)).toHaveLength(12);
    });
  });
});
