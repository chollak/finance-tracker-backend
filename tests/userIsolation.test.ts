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

/**
 * Kapelka for more than one person (#754): what one user wrote, the other can neither read, change nor delete — through
 * any route of the API, built as `src/index.ts` builds it. The owner writes a record, accounts, a move, a category, a
 * savings goal, a merchant rule and their own dollar rate; the stranger tries every route that names one of them by id,
 * and every list, total, export and sync of their own must not show any of it. After all of that the owner's data is
 * as it was.
 *
 * A route added later that takes an id of the user's data belongs in `FOREIGN_ROUTES` below.
 */

const OWNER = 597843119;
const STRANGER = 222333444;
const today = todayDateOnly();
/** A word only the owner's data has: none of the stranger's answers may contain it. */
const MARK = 'ВЛАДЕЛЕЦ754';

describe('one user cannot reach another user\'s data (#754)', () => {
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
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'i754-isolation-'));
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

  /** The owner's data, written through the API as a client writes it. */
  async function ownersData() {
    const accounts = (await ok('GET', '/accounts', OWNER)).accounts as Array<{ id: string; name: string; currency: string }>;
    const card = accounts.find(account => account.name === 'Карта')!;
    const cash = (await ok('POST', '/accounts', OWNER, { name: `Нал ${MARK}`, kind: 'cash', currency: 'UZS' }));
    const category = await ok('POST', '/categories', OWNER, { type: 'expense', name: `Кат ${MARK}`, color: 'mint' });
    const record = await ok('POST', '/transactions', OWNER, {
      amount: 25000, type: 'expense', categoryId: category.id, description: `кофе ${MARK}`, merchant: `DEMO ${MARK}`, date: today,
    });
    const move = await ok('POST', '/moves', OWNER, { kind: 'transfer', fromAccountId: card.id, toAccountId: cash.id, amountMinor: 1_000_000, note: MARK });
    const goal = await ok('POST', '/savings-goals', OWNER, { name: `Цель ${MARK}`, targetMinor: 100_000_000, currency: 'UZS' });
    const rule = await ok('PUT', '/merchant-rules', OWNER, { merchant: `DEMO ${MARK}`, categoryId: category.id });
    await ok('PUT', '/rates/usd/own', OWNER, { rateMinor: 1_234_500 });
    return { card, cash, category, record, move, goal, rule };
  }

  /** Everything of the owner's that a later answer could show, as the owner reads it. */
  async function ownersView() {
    return {
      records: (await ok('GET', '/transactions', OWNER)).items,
      accounts: (await ok('GET', '/accounts', OWNER)).accounts,
      categories: await ok('GET', '/categories', OWNER),
      goals: await ok('GET', '/savings-goals', OWNER),
      rules: await ok('GET', '/merchant-rules', OWNER),
      rate: await ok('GET', '/rates/usd', OWNER),
      settings: await ok('GET', '/settings', OWNER),
    };
  }

  it('the stranger is refused on every route that names the owner\'s data, and changes nothing', async () => {
    const owner = await ownersData();
    const before = await ownersView();
    // The stranger exists too, with data of their own
    const strangerCard = ((await ok('GET', '/accounts', STRANGER)).accounts as Array<{ id: string; name: string }>)
      .find(account => account.name === 'Карта')!;
    const strangerCategories = await ok('GET', '/categories', STRANGER) as Array<{ id: string; type: string; parentId: string | null }>;
    const strangerExpense = strangerCategories.find(category => category.type === 'expense' && !category.parentId)!;

    const FOREIGN_ROUTES: Array<[string, string, unknown?]> = [
      ['GET', `/transactions/${owner.record.id}`],
      ['PUT', `/transactions/${owner.record.id}`, { description: 'чужое' }],
      ['DELETE', `/transactions/${owner.record.id}`],
      ['POST', `/transactions/${owner.record.id}/restore`],
      ['PATCH', `/accounts/${owner.cash.id}`, { name: 'чужое' }],
      ['DELETE', `/accounts/${owner.cash.id}`],
      ['GET', `/accounts/${owner.cash.id}/operations`],
      ['DELETE', `/moves/${owner.move.id}`],
      ['POST', `/moves/${owner.move.id}/restore`],
      ['PATCH', `/categories/${owner.category.id}`, { name: 'чужое' }],
      ['DELETE', `/categories/${owner.category.id}`],
      ['GET', `/analytics/categories/${owner.category.id}`],
      ['PATCH', `/savings-goals/${owner.goal.id}`, { name: 'чужое' }],
      ['DELETE', `/savings-goals/${owner.goal.id}`],
      ['GET', `/subscription/${OWNER}`],
      // The stranger's own data pointed at the owner's: a record, a move, a goal, a rule, a subcategory
      ['POST', '/transactions', { amount: 1000, type: 'expense', category: 'Кафе', accountId: owner.cash.id, date: today }],
      ['POST', '/transactions', { amount: 1000, type: 'expense', categoryId: owner.category.id, date: today }],
      ['POST', '/moves', { kind: 'transfer', fromAccountId: strangerCard.id, toAccountId: owner.cash.id, amountMinor: 1000 }],
      ['POST', '/savings-goals', { name: 'чужая', targetMinor: 1000, currency: 'UZS', accountId: owner.cash.id }],
      ['PUT', '/merchant-rules', { merchant: 'DEMO X', categoryId: owner.category.id }],
      ['POST', '/categories', { type: 'expense', name: 'Под', color: 'mint', parentId: owner.category.id }],
      ['PATCH', `/categories/${strangerExpense.id}`, { parentId: owner.category.id }],
      ['PATCH', '/settings', { defaultAccountId: owner.cash.id }],
    ];

    for (const [method, url, body] of FOREIGN_ROUTES) {
      const answer = await call(method, url, STRANGER, body);
      // 403, 404 or a refused body — never a success, never the owner's data in the answer
      if (answer.status < 400) throw new Error(`${method} ${url} answered the stranger ${answer.status}: ${answer.text}`);
      expect(answer.text).not.toContain(MARK);
    }

    expect(await ownersView()).toEqual(before);
  });

  it('no list, total, export or sync of the stranger shows the owner\'s data', async () => {
    await ownersData();

    const READS = [
      '/transactions', '/transactions/totals', '/transactions/frequent', '/accounts', '/categories', '/savings-goals',
      '/merchant-rules', '/rates/usd', '/settings', '/analytics', '/sync?since=0', '/export', '/goals', '/audits/current',
    ];
    for (const url of READS) {
      const answer = await call('GET', url, STRANGER);
      if (answer.status >= 500) throw new Error(`GET ${url}: ${answer.status} ${answer.text}`);
      expect({ url, leaked: answer.text.includes(MARK) }).toEqual({ url, leaked: false });
    }

    // The stranger's own dollar rate is not the owner's
    const rate = await ok('GET', '/rates/usd', STRANGER);
    expect(JSON.stringify(rate)).not.toContain('1234500');
    // Their records are none
    expect((await ok('GET', '/transactions', STRANGER)).items).toEqual([]);
    expect((await ok('GET', '/sync?since=0', STRANGER)).transactions).toEqual([]);
  });
});
