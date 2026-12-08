import 'reflect-metadata';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DataSource } from 'typeorm';
import { telegramAccess } from '../src/shared/domain/access/telegramAccess';
import { AppConfig } from '../src/shared/infrastructure/config/appConfig';
import {
  createAppDataSource,
  createSyncReadDataSource,
  initializeDatabases,
} from '../src/shared/infrastructure/database/database.config';
import { buildServer } from '../src/delivery/web/express/expressServer';
import { resetSharedRateLimiters } from '../src/delivery/web/express/middleware/rateLimitMiddleware';
import { TransactionModule } from '../src/modules/transaction/transactionModule';
import { CategoryModule } from '../src/modules/category/categoryModule';
import { SqliteCategoryRepository } from '../src/modules/category/infrastructure/SqliteCategoryRepository';
import { CATEGORY_PRESETS } from '../src/modules/category/domain/categoryPresets';
import { AccountModule } from '../src/modules/account/accountModule';
import { starterAccountId } from '../src/modules/account/domain/account';
import { UserModule } from '../src/modules/user/userModule';
import { SqliteUserRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserRepository';
import { SqliteUserSettingsRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserSettingsRepository';
import { SyncModule } from '../src/modules/sync/syncModule';
import { SqliteSyncStore } from '../src/modules/sync/infrastructure/SqliteSyncStore';
import { purgeOldTombstones, startNewEpoch } from '../src/modules/sync/infrastructure/syncCounter';
import * as syncCounterModule from '../src/modules/sync/infrastructure/syncCounter';
import { todayDateOnly } from '../src/shared/domain/dates/dateOnly';
import { DatabaseFile, prepareDatabaseOnce } from './helpers/testDatabase';
import { recordsOn } from './helpers/records';
import { listenOnLoopback, LoopbackServer } from './helpers/testServer';

/**
 * #480: `GET /api/sync` — the changes of the iOS app's copy after its cursor (ios-offline-sync.md, section 2). The app's
 * connection and the read-only one of sync are both open on the same temp file, as the app opens them.
 */

const OWNER = 900000480;
const OTHER = 900000481;
const TOKEN = 'i480Xq7Lm2Vz9Rk4Tw8Jp3Nc6Hy5Gb1Df0SuEa';
const SESSIONS: Record<string, number> = { 'session-owner-480': OWNER, 'session-other-480': OTHER };
const today = todayDateOnly();

const unusedModule = new Proxy({}, { get: () => () => ({}) }) as any;
const authModule = new Proxy({}, {
  get: (_target, key) => key === 'getWebSessionUseCase'
    ? () => ({
      execute: async ({ sessionSecret }: { sessionSecret: string }) =>
        ({ success: true, data: SESSIONS[sessionSecret] ? { telegramId: String(SESSIONS[sessionSecret]) } : null }),
    })
    : () => ({}),
}) as any;

type Headers = Record<string, string>;
const sessionOf = (telegramId: number): Headers => ({
  Cookie: `daftar_session=${Object.keys(SESSIONS).find(secret => SESSIONS[secret] === telegramId)}`,
});
const asOwner = sessionOf(OWNER);

describe('GET /api/sync (#480)', () => {
  const saved = {
    NODE_ENV: process.env.NODE_ENV,
    SHORTCUT_CAPTURE_TOKEN: process.env.SHORTCUT_CAPTURE_TOKEN,
    SHORTCUT_CAPTURE_OWNER: process.env.SHORTCUT_CAPTURE_OWNER,
  };
  const migrated = prepareDatabaseOnce();
  let file: DatabaseFile;
  let app: DataSource;
  let read: DataSource;
  let transactionModule: TransactionModule;
  let userModule: UserModule;
  let accountModule: AccountModule;
  let categoryModule: CategoryModule;
  let api: LoopbackServer;

  beforeEach(async () => {
    process.env.NODE_ENV = 'production';
    process.env.SHORTCUT_CAPTURE_TOKEN = TOKEN;
    process.env.SHORTCUT_CAPTURE_OWNER = String(OWNER);
    jest.replaceProperty(AppConfig, 'TELEGRAM_ACCESS', telegramAccess([String(OWNER), String(OTHER)]));
    await resetSharedRateLimiters();

    file = migrated.newFile();
    app = await file.open();
    read = createSyncReadDataSource(file.file);
    await read.initialize();

    const records = recordsOn(app);
    categoryModule = new CategoryModule(new SqliteCategoryRepository(app));
    accountModule = new AccountModule(records.accountRepository, {
      defaultAccount: userId => userModule.defaultAccountId(userId),
      records: { recordsOf: (userId, accountId) => transactionModule.recordsOfAccount(userId, accountId) },
    }, records.moveRepository);
    userModule = new UserModule(new SqliteUserRepository(app), new SqliteUserSettingsRepository(app));
    transactionModule = new TransactionModule(records.repository, {
      categoryResolver: categoryModule.getCatalog(),
      accountResolver: accountModule.getBook(),
    });
    const syncModule = new SyncModule(
      new SqliteSyncStore(read),
      SyncModule.preparation({ accounts: accountModule.getBook(), categories: categoryModule.getCatalog() }),
      app
    );

    const router = buildServer(
      transactionModule, userModule, unusedModule, unusedModule,
      { categoryModule, accountModule, fxModule: unusedModule, exportModule: unusedModule, auditModule: unusedModule, authModule, syncModule }
    );
    const server = express();
    server.use('/api', router);
    api = await listenOnLoopback(server);
  });

  afterEach(async () => {
    await api.close();
    if (read.isInitialized) await read.destroy();
    await file.remove();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    jest.restoreAllMocks();
  });

  async function call(url: string, headers: Headers = asOwner): Promise<{ status: number; body: any }> {
    const res = await fetch(`${api.baseUrl}/api${url}`, { headers });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  /** The `data` of `GET /api/sync` with this query. */
  async function sync(query: Record<string, string | number> = {}, headers: Headers = asOwner): Promise<any> {
    const params = new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)]));
    const res = await call(`/sync?${params}`, headers);
    if (res.status !== 200) throw new Error(`GET /api/sync?${params}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.data;
  }

  const userIdOf = async (telegramId: number) =>
    (await userModule.getGetOrCreateUserUseCase().execute({ telegramId: String(telegramId) })).id;

  async function recordOf(telegramId: number, overrides: Record<string, unknown> = {}): Promise<string> {
    const created = await transactionModule.getCreateTransactionUseCase().execute({
      userId: await userIdOf(telegramId), amount: 25000, type: 'expense', category: 'Кафе', description: 'кофе',
      date: today, ...overrides,
    } as never);
    if (!created.success) throw created.error;
    return created.data;
  }

  const counter = async () => (await app.query(`SELECT seq, purged_seq AS purgedSeq, epoch FROM sync_counter`))[0];

  describe('a user the server has made nothing for yet', () => {
    it('200: «Карта» and the starter categories are made before the snapshot and come in the answer', async () => {
      const answer = await sync();

      const owner = await userIdOf(OWNER);
      expect(answer).toMatchObject({ reset: false, hasMore: false, epoch: (await counter()).epoch, cursor: (await counter()).seq });
      expect(answer.accounts).toEqual([expect.objectContaining({ id: starterAccountId(owner), name: 'Карта', userId: owner })]);
      expect(answer.accounts[0]).not.toHaveProperty('balanceMinor');
      expect(answer.categories).toHaveLength(CATEGORY_PRESETS.length);
      expect(new Set(answer.categories.map((category: { userId: string }) => category.userId))).toEqual(new Set([owner]));
      expect(answer.checks).toEqual({
        cursor: answer.cursor,
        accounts: [{ id: starterAccountId(owner), balanceMinor: 0 }],
        totalMinor: 0,
        month: expect.objectContaining({ incomeMinor: 0, expenseMinor: 0, needsReviewCount: 0 }),
      });
    });

    it('for a known user it writes nothing (#335): the app’s connection sends only reads, and no row changes', async () => {
      await recordOf(OWNER);
      await sync();
      const changes = async () => Number((await app.query(`SELECT total_changes() AS n`))[0].n);
      const before = await changes();
      const logged = jest.spyOn(app.logger, 'logQuery');

      await sync();

      const writing = logged.mock.calls.map(([query]) => query).filter(query => !/^\s*(SELECT|PRAGMA)\b/i.test(query));
      logged.mockRestore();
      expect(writing).toEqual([]);
      expect(await changes()).toBe(before);
    });

    it('a starter category added since (one more in CATEGORY_PRESETS than the user has) is made and comes as a change', async () => {
      const first = await sync();
      // As if the presets got one more after the user's were made: one of the user's is missing now
      const missing = first.categories.find((category: { presetKey: string | null }) => category.presetKey === 'cafe');
      await app.query(`DELETE FROM categories WHERE id = ?`, [missing.id]);

      const next = await sync({ since: first.cursor, epoch: first.epoch });

      expect(next.deleted).toEqual([{ entity: 'category', id: missing.id, seq: first.cursor + 1 }]);
      expect(next.categories).toEqual([expect.objectContaining({ presetKey: 'cafe', name: missing.name, type: missing.type })]);
      expect(next.categories[0].seq).toBeGreaterThan(first.cursor + 1);
      expect(next.cursor).toBe((await counter()).seq);
    });
  });

  describe('pages', () => {
    /** Every page from `since`, `limit` at a time. */
    async function allPages(limit: number, since = 0, epoch = ''): Promise<any[]> {
      const pages: any[] = [];
      for (;;) {
        const page = await sync({ since, epoch, limit });
        pages.push(page);
        if (!page.hasMore) return pages;
        since = page.cursor;
        epoch = page.epoch;
      }
    }

    const changesOf = (page: any) => [
      ...page.transactions.map((row: any) => ['transaction', row.id, row.seq]),
      ...page.accounts.map((row: any) => ['account', row.id, row.seq]),
      ...page.moves.map((row: any) => ['move', row.id, row.seq]),
      ...page.categories.map((row: any) => ['category', row.id, row.seq]),
      ...page.deleted.map((row: any) => [`deleted ${row.entity}`, row.id, row.seq]),
    ];

    it('limit rows a page, by number, none twice; hasMore until the last; the cursor of a page is its last number, of the last S', async () => {
      const ids = [];
      for (let i = 0; i < 5; i++) ids.push(await recordOf(OWNER, { description: `запись ${i}` }));

      const pages = await allPages(4);

      const changes = pages.flatMap(changesOf);
      const total = CATEGORY_PRESETS.length + 1 + 5;
      expect(changes).toHaveLength(total);
      // Each page has the numbers right after the page before: page by page, sorted within a page, they are in order
      const numbers = pages.flatMap(page => changesOf(page).map(([, , seq]) => seq as number).sort((a, b) => a - b));
      expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
      expect(new Set(numbers).size).toBe(total);
      expect(pages.map(page => changesOf(page).length)).toEqual(Array.from({ length: Math.ceil(total / 4) }, (_, i) => Math.min(4, total - 4 * i)));
      for (const page of pages.slice(0, -1)) {
        expect(page.hasMore).toBe(true);
        expect(page.cursor).toBe(Math.max(...changesOf(page).map(([, , seq]) => seq as number)));
        expect(page.checks).toBeNull();
      }
      const last = pages[pages.length - 1];
      expect([last.hasMore, last.cursor, last.checks.cursor]).toEqual([false, (await counter()).seq, (await counter()).seq]);
      expect(changes.filter(([entity]) => entity === 'transaction').map(([, id]) => id).sort()).toEqual([...ids].sort());
    });

    it('the last page’s cursor is S when the last numbers are another user’s, and nothing of theirs comes', async () => {
      const mine = await sync();
      await recordOf(OTHER);
      await recordOf(OTHER);
      const s = (await counter()).seq;
      expect(s).toBeGreaterThan(mine.cursor);

      const next = await sync({ since: mine.cursor, epoch: mine.epoch });

      expect(changesOf(next)).toEqual([]);
      expect([next.cursor, next.hasMore, next.checks?.cursor]).toEqual([s, false, s]);
      // And from S nothing is read again
      expect(changesOf(await sync({ since: s, epoch: mine.epoch }))).toEqual([]);
    });

    it('a record comes as the history sends it, plus deletedAt, updatedAt, clientId and seq; no parse; deleted ones too', async () => {
      const kept = await recordOf(OWNER, { clientId: 'phone-1', originalText: 'кофе 25000' });
      const deleted = await recordOf(OWNER);
      await transactionModule.getDeleteTransactionUseCase().execute({ id: deleted });
      const removed = await recordOf(OWNER);
      await app.query('DELETE FROM transactions WHERE id = ?', [removed]);

      const answer = await sync();

      const byId = Object.fromEntries(answer.transactions.map((row: any) => [row.id, row]));
      expect(byId[kept]).toMatchObject({
        id: kept, amountMinor: 2500000, type: 'expense', category: 'Кафе', description: 'кофе', date: today,
        clientId: 'phone-1', deletedAt: null, updatedAt: expect.any(String), seq: expect.any(Number),
      });
      expect(byId[kept]).not.toHaveProperty('originalText');
      expect(byId[kept]).not.toHaveProperty('originalParsing');
      expect(byId[deleted].deletedAt).toEqual(expect.any(String));
      expect(byId[removed]).toBeUndefined();
      expect(answer.deleted).toEqual([{ entity: 'transaction', id: removed, seq: expect.any(Number) }]);
    });
  });

  it('checks are the numbers Home shows, of the data of the same snapshot', async () => {
    await recordOf(OWNER, { amount: 100000, type: 'income', category: 'Зарплата', description: 'зарплата' });
    await recordOf(OWNER, { amount: 25000 });
    await recordOf(OWNER, { amount: 7000, needsReview: true });

    const answer = await sync();

    const accounts = (await call('/accounts')).body.data;
    expect(answer.checks.accounts).toEqual(accounts.accounts.map((account: any) => ({ id: account.id, balanceMinor: account.balanceMinor })));
    expect(answer.checks.totalMinor).toBe(accounts.totalMinor);
    const { from, to } = answer.checks.month;
    expect(from <= today && today <= to).toBe(true);
    const totals = (await call(`/transactions/totals?from=${from}&to=${to}`)).body.data;
    expect(answer.checks.month).toEqual({
      from, to, incomeMinor: totals.incomeMinor, expenseMinor: totals.expenseMinor, needsReviewCount: totals.needsReview.count,
    });
    expect(answer.checks.month).toMatchObject({ incomeMinor: 10000000, expenseMinor: 2500000, needsReviewCount: 1 });
    expect(answer.settings).toEqual((await call('/settings')).body?.data ?? answer.settings);
    expect(answer.usdRate).toEqual({ effective: null, cbu: null, own: null });
  });

  it('checks list the accounts as /accounts does: by sortOrder, then by createdAt — the phone orders by it (#500)', async () => {
    await sync();
    const userId = await userIdOf(OWNER);
    // Equal sortOrder; the ids in another order than the moments they were made
    for (const [id, createdAt] of [['acc-c', '2026-01-01 09:00:00'], ['acc-a', '2026-01-02 09:00:00'], ['acc-b', '2026-01-03 09:00:00']]) {
      await app.query(
        `INSERT INTO accounts (id, user_id, name, kind, currency, opening_balance_minor, opening_date, is_hidden, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, 'card', 'UZS', 0, '2026-01-01', 0, 5, ?, ?)`,
        [id, userId, `Счёт ${id}`, createdAt, createdAt]
      );
    }

    const answer = await sync();

    const ids = answer.checks.accounts.map((account: { id: string }) => account.id);
    expect(ids.slice(0, 3)).toEqual(['acc-c', 'acc-a', 'acc-b']);
    expect(ids).toEqual((await call('/accounts')).body.data.accounts.map((account: { id: string }) => account.id));
  });

  describe('reset', () => {
    async function firstSync() {
      await recordOf(OWNER);
      return sync();
    }

    it('since below purged_seq: a tombstone the phone did not see is gone', async () => {
      const first = await firstSync();
      await app.query(`UPDATE sync_counter SET purged_seq = ?`, [first.cursor + 1]);

      const answer = await sync({ since: first.cursor, epoch: first.epoch });

      expect(answer).toMatchObject({ reset: true, cursor: 0, hasMore: false, transactions: [], checks: null, epoch: first.epoch });
    });

    it('since above S: the database is older than the copy', async () => {
      const first = await firstSync();
      expect((await sync({ since: first.cursor + 1, epoch: first.epoch })).reset).toBe(true);
    });

    it('another epoch, even once the counter caught up; no epoch; an empty one', async () => {
      const first = await firstSync();
      const newEpoch = await startNewEpoch(app);
      expect(newEpoch).not.toBe(first.epoch);

      expect((await sync({ since: first.cursor, epoch: first.epoch })).reset).toBe(true);
      expect((await sync({ since: first.cursor })).reset).toBe(true);
      expect((await sync({ since: first.cursor, epoch: '' })).reset).toBe(true);
      expect(await sync({ since: first.cursor, epoch: newEpoch })).toMatchObject({ reset: false, cursor: first.cursor });
    });

    it('never from 0: the first load is what a reset asks for', async () => {
      await firstSync();
      expect((await sync({ since: 0, epoch: 'someone-else' })).reset).toBe(false);
    });
  });

  describe('who may ask, and how', () => {
    it('401 without a session', async () => {
      const res = await call('/sync', {});
      expect([res.status, res.body.code]).toEqual([401, 'MISSING_AUTH_HEADER']);
    });

    it('the Shortcut token does not open it', async () => {
      const withToken = await call('/sync', { 'X-Shortcut-Capture-Token': TOKEN });
      expect(withToken).toEqual(await call('/sync', {}));
      expect(withToken.status).toBe(401);
    });

    it.each([
      'since=-1', 'since=abc', 'since=1.5', 'since=1e3', 'since=1&since=2', 'since=99999999999999999999',
      'limit=0', 'limit=2001', 'limit=x', 'epoch=a&epoch=b',
    ])('400 for %s', async query => {
      const res = await call(`/sync?${query}`);
      expect([res.status, res.body.error?.code ?? res.body.code]).toEqual([400, 'VALIDATION_ERROR']);
    });

    it('limit 2000 is the most', async () => {
      expect((await call('/sync?limit=2000')).status).toBe(200);
    });
  });

  /**
   * #491: the read-only connection is one; two answers at once would mix their BEGINs on it, and the second would read
   * inside the first's read transaction. The store's queue runs one snapshot after another. Here the first is held
   * open after its counter: the second does not answer meanwhile; the app's write, asked for after it, waits for the
   * first (the file is locked while it reads) and lands before the second reads, so the second has it.
   */
  it('two /api/sync at once with a write between them: the second reads after the first, and has the write', async () => {
    const id = await recordOf(OWNER);
    const first = await sync();
    const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let firstRead!: () => void;
    const counterRead = new Promise<void>(resolve => { firstRead = resolve; });
    const readCounter = syncCounterModule.readSyncCounter;
    jest.spyOn(syncCounterModule, 'readSyncCounter')
      .mockImplementationOnce(async dataSource => {
        const read = await readCounter(dataSource);
        firstRead();
        await gate;
        return read;
      })
      .mockImplementation(readCounter);

    const a = sync({ since: first.cursor, epoch: first.epoch });
    await counterRead;
    let bAnswered = false;
    const b = sync({ since: first.cursor, epoch: first.epoch }).then(answer => { bAnswered = true; return answer; });
    await pause(100);
    const write = transactionModule.getUpdateTransactionUseCase().execute({ id, description: 'какао' });
    // The write itself, not a fixed 100 ms: on a busy runner it took longer and «b» missed it (#899). A write the gate
    // held would wait — the pause keeps the test's bound then
    await Promise.race([write, pause(2_000)]);

    const answeredInside = bAnswered;
    release();
    expect(answeredInside).toBe(false);
    expect((await write).success).toBe(true);
    expect([(await a).cursor, (await a).transactions]).toEqual([first.cursor, []]);
    expect((await b).transactions).toEqual([expect.objectContaining({ id, description: 'какао', seq: first.cursor + 1 })]);
  });

  /**
   * The read-only connection does not see an open write of the app's (ios-offline-sync.md, «Почему номер надёжен»): a
   * number given inside a transaction that is rolled back is never sent, so the next real change with the same number
   * reaches the phone.
   */
  it('a transaction of the app rolled back during /api/sync: its number is not sent, the next change with it comes', async () => {
    const id = await recordOf(OWNER);
    const first = await sync();
    const s = first.cursor;
    const runner = app.createQueryRunner();
    await runner.startTransaction();
    await runner.query(`UPDATE transactions SET description = 'чай' WHERE id = ?`, [id]);
    expect((await runner.query(`SELECT seq FROM sync_counter`))[0].seq).toBe(s + 1);

    const during = await sync({ since: s, epoch: first.epoch });
    await runner.rollbackTransaction();

    expect([during.cursor, during.transactions]).toEqual([s, []]);
    expect((await counter()).seq).toBe(s);
    await transactionModule.getUpdateTransactionUseCase().execute({ id, description: 'какао' });
    const after = await sync({ since: during.cursor, epoch: first.epoch });
    expect(after.transactions).toEqual([expect.objectContaining({ id, description: 'какао', seq: s + 1 })]);
    expect(after.cursor).toBe(s + 1);
  });
});

describe('the connection of sync (#480)', () => {
  let dir: string;
  const open: DataSource[] = [];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'i480-'));
  });

  afterEach(async () => {
    for (const ds of open.splice(0)) if (ds.isInitialized) await ds.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('opens after the app’s: a start on an empty folder without a database file goes through', async () => {
    const file = path.join(dir, 'data', 'database.sqlite');
    const app = createAppDataSource(file);
    const read = createSyncReadDataSource(file);
    open.push(read, app);

    await initializeDatabases(app, read, file, path.join(dir, 'data', 'backups'));

    expect(await read.query(`SELECT id FROM sync_counter`)).toEqual([{ id: 1 }]);
    await expect(read.query(`UPDATE sync_counter SET seq = seq + 1`)).rejects.toThrow(/SQLITE_READONLY/);
  });

  it('opened before it, on a new install, it would fail: there is no file yet', async () => {
    const read = createSyncReadDataSource(path.join(dir, 'database.sqlite'));
    open.push(read);
    await expect(read.initialize()).rejects.toThrow(/SQLITE_CANTOPEN/);
  });
});

describe('tombstones older than 90 days (#480)', () => {
  const migrated = prepareDatabaseOnce();
  let file: DatabaseFile;
  let app: DataSource;

  beforeEach(async () => {
    file = migrated.newFile();
    app = await file.open();
  });

  afterEach(() => file.remove());

  it('go at the start, and purged_seq rises to the highest of them in the same write', async () => {
    const now = new Date('2026-12-02T10:00:00Z');
    await app.query(`UPDATE sync_counter SET seq = 30`);
    const tombstone = (seq: number, deletedAt: string) =>
      app.query(`INSERT INTO sync_tombstones (seq, user_id, entity, row_id, deleted_at) VALUES (?, 'u', 'transaction', ?, ?)`, [seq, `r${seq}`, deletedAt]);
    await tombstone(10, '2026-08-01 09:00:00');
    await tombstone(12, '2026-09-03 09:59:59');
    await tombstone(20, '2026-09-03 10:00:01');

    expect(await purgeOldTombstones(app, now)).toBe(2);

    expect(await app.query(`SELECT seq FROM sync_tombstones`)).toEqual([{ seq: 20 }]);
    expect((await app.query(`SELECT purged_seq FROM sync_counter`))[0].purged_seq).toBe(12);
    // Nothing older left: nothing changes
    expect(await purgeOldTombstones(app, now)).toBe(0);
    expect((await app.query(`SELECT purged_seq FROM sync_counter`))[0].purged_seq).toBe(12);
  });
});
