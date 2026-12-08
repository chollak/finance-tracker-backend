import 'reflect-metadata';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { AppConfig } from '../src/shared/infrastructure/config/appConfig';
import { AppDataSource, SyncReadDataSource } from '../src/shared/infrastructure/database/database.config';
import { runMigrationsWithBackup } from '../src/shared/infrastructure/database/migrationRunner';
import { todayDateOnly } from '../src/shared/domain/dates/dateOnly';
import { createModules } from '../src/appModules';
import { buildServer } from '../src/delivery/web/express/expressServer';
import { createHttpApp } from '../src/delivery/web/express/httpApp';
import { listenOnLoopback, LoopbackServer } from './helpers/testServer';

import { USER_DATA_TABLES } from '../src/modules/user/infrastructure/persistence/SqliteUserDataEraser';

/**
 * «Удалить мои данные» (#773): after DELETE /api/me/data nothing of the person is left in any table that names a user,
 * and nothing of another person went with it. The second case fails when a migration adds a table with a user column
 * that the eraser does not know — add it to `USER_DATA_TABLES`.
 */

const OWNER = 597843119;
const STRANGER = 222333444;
const today = todayDateOnly();
const MARK = 'ВЛАДЕЛЕЦ773';
/** Columns that name a person. */
const USER_COLUMN = /^(user_?id|telegram_id|chat_id)$/i;

// Two people's data written through the whole HTTP app and erased: ~0.6 s alone, past Jest's 5 s on CI's runner
// shared by half its cores (PR 870, 2026-12-08)
jest.setTimeout(20_000);

describe('a person deletes their data (#773)', () => {
  let dir: string;
  let api: LoopbackServer;

  async function call(method: string, url: string, telegramId: number, body?: unknown): Promise<{ status: number; text: string; body: any }> {
    const res = await fetch(`${api.baseUrl}/api${url}`, {
      method,
      headers: { 'X-Dev-User-Id': String(telegramId), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text, body: text.startsWith('{') ? JSON.parse(text) : text };
  }

  async function ok(method: string, url: string, telegramId: number, body?: unknown): Promise<any> {
    const answer = await call(method, url, telegramId, body);
    if (answer.status >= 300) throw new Error(`${method} ${url}: ${answer.status} ${answer.text}`);
    return answer.body.data;
  }

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'i773-delete-'));
    const file = path.join(dir, 'database.sqlite');
    AppDataSource.setOptions({ database: file });
    await AppDataSource.initialize();
    const [main] = await AppDataSource.query('PRAGMA database_list');
    if (main?.file !== fs.realpathSync(file)) {
      await AppDataSource.destroy();
      throw new Error(`AppDataSource opened ${main?.file}, not the temp file ${file}`);
    }
    await runMigrationsWithBackup(AppDataSource, file, path.join(dir, 'backups'));
    SyncReadDataSource.setOptions({ database: file });
    await SyncReadDataSource.initialize();
  });

  afterAll(async () => {
    if (SyncReadDataSource.isInitialized) await SyncReadDataSource.destroy();
    if (AppDataSource.isInitialized) await AppDataSource.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    jest.replaceProperty(AppConfig, 'OPENAI_API_KEY', 'sk-test-placeholder');
    jest.spyOn(AppConfig, 'getWebAppUrl').mockReturnValue('https://miniapp.test');
    const loopbackOnly = globalThis.fetch;
    jest.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname !== '127.0.0.1') throw new Error(`A request off the machine: ${url.origin}`);
      return loopbackOnly(input, init);
    });
    for (const { name } of await AppDataSource.query(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('migrations', 'sync_counter')`)) {
      await AppDataSource.query(`DELETE FROM "${name}"`);
    }
    const modules = createModules();
    const { categoryModule, accountModule, fxModule, transactionModule, quickCaptureModule, userModule, subscriptionModule, exportModule, authModule, auditModule, syncModule, statementImportModule } = modules;
    const router = buildServer(transactionModule, userModule, subscriptionModule, quickCaptureModule, { categoryModule, accountModule, fxModule, exportModule, authModule, auditModule, syncModule, statementImportModule });
    api = await listenOnLoopback(createHttpApp(router, dir));
  });

  afterEach(async () => {
    await api.close();
    jest.restoreAllMocks();
  });

  async function rowsOf(ids: string[]): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    const marks = ids.map(() => '?').join(', ');
    for (const { table, columns } of USER_DATA_TABLES) {
      const where = columns.map(column => `"${column}" IN (${marks})`).join(' OR ');
      const [{ n }] = await AppDataSource.query(`SELECT COUNT(*) AS n FROM "${table}" WHERE ${where}`, columns.flatMap(() => ids));
      if (Number(n) > 0) counts[table] = Number(n);
    }
    return counts;
  }

  async function idsOf(telegramId: number): Promise<string[]> {
    const [user] = await AppDataSource.query('SELECT id FROM users WHERE telegram_id = ?', [String(telegramId)]);
    return [user.id, String(telegramId)];
  }

  async function writeData(telegramId: number) {
    const accounts = (await ok('GET', '/accounts', telegramId)).accounts as Array<{ id: string; name: string }>;
    const card = accounts.find(account => account.name === 'Карта')!;
    const cash = await ok('POST', '/accounts', telegramId, { name: `Нал ${MARK}`, kind: 'cash', currency: 'UZS' });
    const category = await ok('POST', '/categories', telegramId, { type: 'expense', name: `Кат ${MARK}`, color: 'mint' });
    await ok('POST', '/transactions', telegramId, { amount: 25000, type: 'expense', categoryId: category.id, description: MARK, date: today });
    await ok('POST', '/moves', telegramId, { kind: 'transfer', fromAccountId: card.id, toAccountId: cash.id, amountMinor: 1_000_000 });
    await ok('POST', '/savings-goals', telegramId, { name: `Цель ${MARK}`, targetMinor: 100_000_000, currency: 'UZS' });
    await ok('PUT', '/merchant-rules', telegramId, { merchant: `DEMO ${MARK}`, categoryId: category.id });
    await ok('PUT', '/rates/usd/own', telegramId, { rateMinor: 1_234_500 });
  }

  it('nothing of the person is left; the other person keeps everything', async () => {
    await writeData(OWNER);
    await writeData(STRANGER);
    const ownerIds = await idsOf(OWNER);
    // A row from before the UUID: named by the Telegram id
    await AppDataSource.query(
      `INSERT INTO usage_limits (id, user_id, period_start, period_end, transactions_count, voice_inputs_count, created_at, updated_at)
       VALUES ('legacy-773', ?, date('now'), date('now', '+1 month'), 1, 0, datetime('now'), datetime('now'))`, [String(OWNER)]
    );
    expect(Object.keys(await rowsOf(ownerIds)).length).toBeGreaterThan(5);
    expect((await rowsOf([String(OWNER)])).usage_limits).toBe(1);
    const strangerBefore = await rowsOf(await idsOf(STRANGER));

    const answer = await ok('DELETE', '/me/data', OWNER);

    expect(answer.deletedRows).toBeGreaterThan(0);
    expect(await rowsOf(ownerIds)).toEqual({});
    expect(await rowsOf(await idsOf(STRANGER))).toEqual(strangerBefore);
    // The next request starts them again, as a newcomer: the starter accounts, no records
    expect((await ok('GET', '/transactions', OWNER)).items).toEqual([]);
  });

  it('every table with a column that names a person is erased', async () => {
    const known = new Set(USER_DATA_TABLES.flatMap(({ table, columns }) => columns.map(column => `${table}.${column}`)));
    const missing: string[] = [];
    for (const { name } of await AppDataSource.query(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)) {
      for (const { name: column } of await AppDataSource.query(`PRAGMA table_info("${name}")`)) {
        if (USER_COLUMN.test(column) && !known.has(`${name}.${column}`)) missing.push(`${name}.${column}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
