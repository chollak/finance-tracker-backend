import 'reflect-metadata';
import util from 'util';
import express, { Router } from 'express';
import { randomUUID } from 'crypto';
import { telegramAccess } from '../src/shared/domain/access/telegramAccess';
import { AppConfig } from '../src/shared/infrastructure/config/appConfig';
import { winstonLogger } from '../src/shared/infrastructure/logging';
import { buildServer } from '../src/delivery/web/express/expressServer';
import { resetSharedRateLimiters } from '../src/delivery/web/express/middleware/rateLimitMiddleware';
import { TransactionModule } from '../src/modules/transaction/transactionModule';
import { CategoryModule } from '../src/modules/category/categoryModule';
import { SqliteCategoryRepository } from '../src/modules/category/infrastructure/SqliteCategoryRepository';
import { AccountModule } from '../src/modules/account/accountModule';
import { UserModule } from '../src/modules/user/userModule';
import { SqliteUserRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserRepository';
import { SqliteUserSettingsRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserSettingsRepository';
import { prepareDatabaseOnce, TestDatabase } from './helpers/testDatabase';
import { recordsOn } from './helpers/records';
import { listenOnLoopback, LoopbackServer } from './helpers/testServer';
import { signedInitData } from './helpers/telegramInitData';

/**
 * #464: the app token — `SHORTCUT_CAPTURE_TOKEN` for `SHORTCUT_CAPTURE_OWNER` — opens only what writes and the check of
 * the token itself: `POST /api/quick-capture`, `POST /api/quick-capture/payment`, `POST /api/quick-capture/record` (#655)
 * and `GET /api/quick-capture/ping`. The
 * six records routes it opened since FT-218 (the history, the categories, the accounts list; delete, restore and edit a
 * record) sign in as every other route does — initData, the session of the sign-in (the iOS app since #454) — so a
 * leaked token reads and edits nothing.
 */

const OWNER = 900000464;
const OTHER = 111;
/** Made up for the tests, in mixed case so no piece of it turns up in a log by chance. */
const TOKEN = 'i464Xq7Lm2Vz9Rk4Tw8Jp3Nc6Hy5Gb1Df0SuEa';
const BOT_TOKEN = 'test-bot-token-464';
/** The secret of the owner's session cookie; the session itself is the auth module's, stubbed here. */
const SESSION = 'session-secret-464';

/** The routes the token opens, as the routers declare them. */
const TOKEN_ROUTES = ['POST /quick-capture/', 'POST /quick-capture/payment', 'POST /quick-capture/record', 'GET /quick-capture/ping'];
const RECORDS_ROUTES = [
  'GET /transactions/',
  'GET /categories/',
  'GET /accounts/',
  'DELETE /transactions/:id',
  'POST /transactions/:id/restore',
  'PUT /transactions/:id',
];

/** Any module method buildServer calls gives an empty object: the routes of these modules are only refused here. */
const unusedModule = new Proxy({}, { get: () => () => ({}) }) as any;

/** The auth module as far as the session cookie goes: `SESSION` is the owner's session, any other cookie none. */
const authModule = new Proxy({}, {
  get: (_target, key) => key === 'getWebSessionUseCase'
    ? () => ({
      execute: async ({ sessionSecret }: { sessionSecret: string }) =>
        ({ success: true, data: sessionSecret === SESSION ? { telegramId: String(OWNER) } : null }),
    })
    : () => ({}),
}) as any;

type Headers = Record<string, string>;
interface Answer {
  status: number;
  body: any;
}

const byToken: Headers = { 'X-Shortcut-Capture-Token': TOKEN };
const asOwner = (): Headers => ({ Authorization: `tma ${signedInitData(OWNER, BOT_TOKEN)}` });
const bySession: Headers = { Cookie: `daftar_session=${SESSION}` };

/** What changes between two answers to the same question: the moment, and the uptime of `/api/health`. */
const MOMENT_KEYS = new Set(['timestamp', 'uptime']);

function withoutTimestamps(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutTimestamps);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).filter(([key]) => !MOMENT_KEYS.has(key)).map(([key, inner]) => [key, withoutTimestamps(inner)])
    );
  }
  return value;
}

/** `^\/transactions\/?(?=\/|$)` — how Express 4 keeps `router.use('/transactions', …)` — back to `/transactions`. */
function mountPathOf(layer: any): string {
  const source: string = layer.regexp.source;
  if (layer.regexp.fast_slash) return '';
  const match = source.match(/^\^((?:\\\/[\w-]+)+)\\\/\?\(\?=\\\/\|\$\)$/);
  if (!match) throw new Error(`Unknown mount path ${source}: teach the test to read it`);
  return match[1].replace(/\\\//g, '/');
}

/** Every route of a router, nested routers too, as `METHOD /path`. */
function routesOf(router: Router, prefix = ''): string[] {
  return (router as any).stack.flatMap((layer: any) => {
    if (layer.route) {
      if (typeof layer.route.path !== 'string') throw new Error('A route path that is not a string: teach the test to read it');
      return Object.keys(layer.route.methods).map(method => `${method.toUpperCase()} ${prefix}${layer.route.path}`);
    }
    if (layer.handle?.stack) return routesOf(layer.handle, `${prefix}${mountPathOf(layer)}`);
    return [];
  });
}

describe('the app token opens only the capture and its own check (#464)', () => {
  const saved = {
    NODE_ENV: process.env.NODE_ENV,
    SHORTCUT_CAPTURE_TOKEN: process.env.SHORTCUT_CAPTURE_TOKEN,
    SHORTCUT_CAPTURE_OWNER: process.env.SHORTCUT_CAPTURE_OWNER,
  };
  let db: TestDatabase;
  let transactionModule: TransactionModule;
  let userModule: UserModule;
  let router: Router;
  let api: LoopbackServer;
  /** Migrated once for the file; each test starts on its own copy (#250). */
  const migrated = prepareDatabaseOnce();

  beforeEach(async () => {
    process.env.NODE_ENV = 'production';
    process.env.SHORTCUT_CAPTURE_TOKEN = TOKEN;
    process.env.SHORTCUT_CAPTURE_OWNER = String(OWNER);
    jest.replaceProperty(AppConfig, 'TELEGRAM_ACCESS', telegramAccess([String(OWNER), String(OTHER)]));
    jest.replaceProperty(AppConfig, 'TG_BOT_API_KEY', BOT_TOKEN);
    await resetSharedRateLimiters();

    db = await migrated.open();

    // Wired the way createModules() wires them, on the test database
    const records = recordsOn(db.dataSource);
    transactionModule = new TransactionModule(records.repository);
    const categoryModule = new CategoryModule(new SqliteCategoryRepository(db.dataSource));
    const accountModule = new AccountModule(records.accountRepository, undefined, records.moveRepository);
    userModule = new UserModule(new SqliteUserRepository(db.dataSource), new SqliteUserSettingsRepository(db.dataSource));
    transactionModule.setCategoryResolver(categoryModule.getCatalog());
    transactionModule.setAccountResolver(accountModule.getBook());
    accountModule.getBook().setDefaultAccountSource(userId => userModule.defaultAccountId(userId));
    accountModule.setRecordSource({ recordsOf: (userId, accountId) => transactionModule.recordsOfAccount(userId, accountId) });

    router = buildServer(
      transactionModule, userModule, unusedModule, unusedModule,
      { categoryModule, accountModule, fxModule: unusedModule, exportModule: unusedModule, auditModule: unusedModule, authModule }
    );
    const app = express();
    app.use('/api', router);
    api = await listenOnLoopback(app);
  });

  afterEach(async () => {
    await api.close();
    await db.close();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    jest.restoreAllMocks();
  });

  async function call(method: string, url: string, headers: Headers = {}, body?: unknown): Promise<Answer> {
    const res = await fetch(`${api.baseUrl}/api${url}`, {
      method,
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: withoutTimestamps(text ? JSON.parse(text) : null) };
  }

  const userIdOf = async (telegramId: number) =>
    (await userModule.getGetOrCreateUserUseCase().execute({ telegramId: String(telegramId) })).id;

  async function recordOf(telegramId: number, overrides: Record<string, unknown> = {}): Promise<string> {
    const created = await transactionModule.getCreateTransactionUseCase().execute({
      userId: await userIdOf(telegramId), amount: 25000, type: 'expense', category: 'Кафе', description: 'кофе',
      date: '2026-10-30', ...overrides,
    } as never);
    if (!created.success) throw created.error;
    return created.data;
  }

  /** The id of the owner's expense category with this name. */
  const categoryIdOf = async (name: string) =>
    (await call('GET', '/categories', asOwner())).body.data
      .find((category: { name: string; type: string }) => category.name === name && category.type === 'expense').id as string;

  const historyIds = async () => (await call('GET', '/transactions', asOwner())).body.data.items.map((item: { id: string }) => item.id);

  /** The six records routes, on a record of the owner's. */
  const recordsRoutes = async (): Promise<Array<[string, string, unknown]>> => {
    const id = await recordOf(OWNER);
    return [
      ['GET', '/transactions', undefined],
      ['GET', '/categories', undefined],
      ['GET', '/accounts', undefined],
      ['DELETE', `/transactions/${id}`, undefined],
      ['POST', `/transactions/${id}/restore`, undefined],
      ['PUT', `/transactions/${id}`, { description: 'чай' }],
    ];
  };

  describe('the six records routes sign in as every route does: the token is no way in', () => {
    it('the token, right or wrong, with or without X-Shortcut-User-Id: 401 MISSING_AUTH_HEADER on all six, nothing changes', async () => {
      const attempts: Headers[] = [
        byToken,
        { ...byToken, 'X-Shortcut-User-Id': String(OWNER) },
        { 'X-Shortcut-Capture-Token': `${TOKEN}x` },
        { 'X-Shortcut-Capture-Token': '' },
        { 'X-Shortcut-User-Id': String(OWNER) },
      ];
      const routes = await recordsRoutes();
      for (const [method, url, body] of routes) {
        for (const headers of attempts) {
          const res = await call(method, url, headers, body);
          expect([method, url, res]).toEqual([method, url, await call(method, url, {}, body)]);
          expect([method, url, res.status, res.body.code]).toEqual([method, url, 401, 'MISSING_AUTH_HEADER']);
        }
      }

      // A path that is off answers the same: the token is not read at all
      delete process.env.SHORTCUT_CAPTURE_TOKEN;
      delete process.env.SHORTCUT_CAPTURE_OWNER;
      for (const [method, url, body] of routes) {
        const res = await call(method, url, byToken, body);
        expect([method, url, res.status, res.body.code]).toEqual([method, url, 401, 'MISSING_AUTH_HEADER']);
      }

      // Still there, not deleted, not changed
      const ids = await historyIds();
      expect(ids).toHaveLength(1);
      expect(await transactionModule.getRepository().findById(ids[0])).toMatchObject({ description: 'кофе' });
    });

    it.each([
      ['the owner’s initData', () => asOwner()],
      ['the owner’s session', () => bySession],
      ['initData next to a wrong token', () => ({ ...asOwner(), 'X-Shortcut-Capture-Token': 'wrong' })],
      ['the session next to the token naming someone else', () => ({ ...bySession, ...byToken, 'X-Shortcut-User-Id': String(OTHER) })],
    ])('%s reads and edits the owner’s records on all six, as before', async (_, signIn) => {
      const id = await recordOf(OWNER);
      await recordOf(OTHER);
      const groceries = await categoryIdOf('Продукты');
      const owner = await userIdOf(OWNER);

      const history = await call('GET', '/transactions', signIn());
      expect(history.status).toBe(200);
      expect(history.body.data.items.map((item: { id: string }) => item.id)).toEqual([id]);
      const categories = await call('GET', '/categories', signIn());
      expect(new Set(categories.body.data.map((category: { userId: string }) => category.userId))).toEqual(new Set([owner]));
      const accounts = await call('GET', '/accounts', signIn());
      expect(accounts.body.data.accounts.map((account: { userId: string }) => account.userId)).toEqual([owner]);

      expect((await call('DELETE', `/transactions/${id}`, signIn())).status).toBe(200);
      expect(await historyIds()).toEqual([]);
      expect((await call('POST', `/transactions/${id}/restore`, signIn())).status).toBe(200);
      expect(await historyIds()).toEqual([id]);
      const moved = await call('PUT', `/transactions/${id}`, signIn(), { categoryId: groceries });
      expect([moved.status, moved.body.data]).toEqual([200, expect.objectContaining({ id, categoryId: groceries, category: 'Продукты' })]);
    });

    it('X-Dev-User-Id never counts in production, also not next to the token', async () => {
      for (const headers of [{ 'X-Dev-User-Id': String(OWNER) }, { ...byToken, 'X-Dev-User-Id': String(OWNER) }]) {
        expect((await call('GET', '/transactions', headers)).status).toBe(401);
      }
    });
  });

  describe('GET /api/quick-capture/ping: «Проверить связь» checks the token, and learns nothing else', () => {
    const usersCount = async () => Number((await db.dataSource.query('SELECT COUNT(*) AS n FROM users'))[0].n);

    it('the right token: 200 { ok: true } and nothing more, no user made, no record read', async () => {
      const before = await usersCount();

      const res = await call('GET', '/quick-capture/ping', byToken);

      expect(res).toEqual({ status: 200, body: { success: true, data: { ok: true } } });
      expect(await usersCount()).toBe(before);
      expect((await call('GET', '/quick-capture/ping', { ...byToken, 'X-Shortcut-User-Id': `0${OWNER}` })).status).toBe(200);
    });

    it('a wrong, cut, empty or missing token is 401 INVALID_SHORTCUT_TOKEN — also next to the owner’s initData or session', async () => {
      for (const headers of [
        { 'X-Shortcut-Capture-Token': `${TOKEN}x` },
        { 'X-Shortcut-Capture-Token': TOKEN.slice(1) },
        { 'X-Shortcut-Capture-Token': '' },
        {},
        asOwner(),
        bySession,
        { ...asOwner(), 'X-Shortcut-Capture-Token': 'wrong' },
      ]) {
        const res = await call('GET', '/quick-capture/ping', headers);
        expect([res.status, res.body.code]).toEqual([401, 'INVALID_SHORTCUT_TOKEN']);
      }
    });

    it('a path that is not set up is 403 SHORTCUT_CAPTURE_DISABLED, as for a capture', async () => {
      delete process.env.SHORTCUT_CAPTURE_TOKEN;
      delete process.env.SHORTCUT_CAPTURE_OWNER;

      const res = await call('GET', '/quick-capture/ping', byToken);
      expect([res.status, res.body.code]).toEqual([403, 'SHORTCUT_CAPTURE_DISABLED']);
      expect(res).toEqual(await call('POST', '/quick-capture', byToken, { text: 'кофе 25000' }));
    });

    it('X-Shortcut-User-Id naming anyone but the owner is 403 ACCESS_DENIED', async () => {
      const res = await call('GET', '/quick-capture/ping', { ...byToken, 'X-Shortcut-User-Id': String(OTHER) });
      expect([res.status, res.body.code]).toEqual([403, 'ACCESS_DENIED']);
    });

    it('counts against the general limit, not the AI one: by address, 100 in 15 minutes', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 101; i++) statuses.push((await call('GET', '/quick-capture/ping', byToken)).status);

      expect(statuses.slice(0, 100).every(status => status === 200)).toBe(true);
      expect(statuses[100]).toBe(429);
    });
  });

  describe('everything else is closed to the token: the answer of a request that does not sign in', () => {
    // 401: every route signs in first, a record's routes too since #271
    it.each([
      ['POST', '/transactions', { amount: 25000, type: 'expense', category: 'Кафе', description: 'кофе', date: '2026-10-30' }, 401],
      ['PATCH', '/categories/:category', { name: 'Кофейни' }, 401],
      ['POST', '/accounts', { name: 'Наличные', kind: 'cash', currency: 'UZS' }, 401],
      ['PATCH', '/accounts/:account', { name: 'Наличные' }, 401],
      ['GET', '/accounts/:account/operations', undefined, 401],
      ['GET', '/export', undefined, 401],
      ['GET', '/transactions/totals', undefined, 401],
      ['GET', '/settings', undefined, 401],
      // The archive's routes went in #273 (tests/deadTransactionRoutes.test.ts)
      ['GET', '/transactions/:record', undefined, 401],
    ])('%s %s', async (method, pattern, body, status) => {
      const record = await recordOf(OWNER);
      const category = await categoryIdOf('Кафе');
      const account = (await call('GET', '/accounts', asOwner())).body.data.accounts[0].id;
      const url = pattern.replace(':record', record).replace(':category', category).replace(':account', account);

      const withToken = await call(method, url, byToken, body);
      expect(withToken).toEqual(await call(method, url, {}, body));
      expect(withToken.status).toBe(status);
    });

    it('opens exactly the capture routes and the ping of all the API’s routes — none of the six', async () => {
      const record = await recordOf(OWNER);
      const routes = routesOf(router);
      expect(routes).toEqual(expect.arrayContaining([...TOKEN_ROUTES, ...RECORDS_ROUTES]));

      const opened: string[] = [];
      for (const route of routes) {
        const [method, pattern] = route.split(' ');
        const url = pattern
          .replace(/:userId\b\??/g, String(OWNER))
          .replace(/:\w+\??/g, record)
          .replace(/\/$/, '');
        // Each request counts from zero: a limit reached halfway would answer both alike
        await resetSharedRateLimiters();
        const without = await call(method, url);
        await resetSharedRateLimiters();
        const withToken = await call(method, url, byToken);
        if (JSON.stringify(withToken) !== JSON.stringify(without)) opened.push(route);
      }

      expect(opened.sort()).toEqual([...TOKEN_ROUTES].sort());
    });
  });

  /**
   * #271: without initData or a session the record's routes answer 401 before they read the record, as every other
   * route does — not 403 for an id that exists and 404 for one that does not. A browser whose session ended gets the
   * login screen from that 401 (`webapp/src/shared/api/client.ts`), the iOS app its «Войти» (#454).
   */
  describe('a record’s routes without any sign-in (#271)', () => {
    it.each([
      ['GET', '', undefined],
      ['DELETE', '', undefined],
      ['POST', '/restore', undefined],
      ['PUT', '', { description: 'чай' }],
    ])('%s /api/transactions/:id%s: 401 MISSING_AUTH_HEADER for an id that exists and one that does not, nothing changes', async (method, suffix, body) => {
      const id = await recordOf(OWNER);

      const known = await call(method, `/transactions/${id}${suffix}`, {}, body);
      const unknown = await call(method, `/transactions/${randomUUID()}${suffix}`, {}, body);

      expect([known.status, known.body]).toEqual([401, { success: false, error: 'Authorization header required', code: 'MISSING_AUTH_HEADER' }]);
      expect(unknown).toEqual(known);
      // The same answer as a route that always signed in first
      expect(known).toEqual(await call('GET', '/transactions/totals'));
      expect(await historyIds()).toEqual([id]);
      expect(await transactionModule.getRepository().findById(id)).toMatchObject({ id, description: 'кофе' });
    });
  });

  describe('someone else’s record', () => {
    it.each([
      ['DELETE', ''],
      ['POST', '/restore'],
      ['PUT', ''],
    ])('%s /api/transactions/:id%s with the owner’s session: 403, nothing changes', async (method, suffix) => {
      const theirs = await recordOf(OTHER);
      const body = method === 'PUT' ? { categoryId: await categoryIdOf('Продукты') } : undefined;

      const withSession = await call(method, `/transactions/${theirs}${suffix}`, bySession, body);
      expect(withSession).toEqual(await call(method, `/transactions/${theirs}${suffix}`, asOwner(), body));
      expect(withSession.status).toBe(403);

      // findById reads only records that are not deleted
      expect(await transactionModule.getRepository().findById(theirs)).toMatchObject({ id: theirs, category: 'Кафе' });
    });
  });

  /**
   * #282, #359: the iOS app tells «запись уже удалена» from «категории уже нет» by `context.resource` of a 404
   * `NOT_FOUND` (`RecordsClient.swift`, `ServerError.notFound`) — the code alone is the same for both, and for a route
   * the server lacks. Builds before #359 read the start of the message instead, and stay on phones until the weekly
   * re-signing: the code and the message are kept as they were, these answers are the contract of both.
   * The app reads them with its session since #454.
   */
  describe('the 404 the iOS app reads (#282, #359)', () => {
    const recordGone = {
      success: false,
      error: { code: 'NOT_FOUND', message: expect.stringMatching(/^Transaction not found: /), context: { resource: 'transaction' } },
    };

    it.each([
      ['DELETE', 'the swipe'],
      ['PUT', 'a category'],
      ['PUT', '«Да, верно»'],
    ])('%s /api/transactions/:id (%s) of a record deleted elsewhere: 404 «Transaction not found»', async (method, edit) => {
      const id = await recordOf(OWNER);
      const body = { 'the swipe': undefined, 'a category': { categoryId: await categoryIdOf('Продукты') }, '«Да, верно»': { needsReview: false } }[edit];
      // Deleted in the Mini App before the app's edit comes
      expect((await call('DELETE', `/transactions/${id}`, asOwner())).status).toBe(200);

      const res = await call(method, `/transactions/${id}`, bySession, body);

      expect(res.status).toBe(404);
      expect(res.body).toMatchObject(recordGone);
    });

    it('POST /api/transactions/:id/restore of a record the server does not have: 404 «Transaction not found»', async () => {
      const res = await call('POST', `/transactions/${randomUUID()}/restore`, bySession);

      expect(res.status).toBe(404);
      expect(res.body).toMatchObject(recordGone);
    });

    it('PUT /api/transactions/:id { categoryId } of a category the owner does not have: 404 «Category not found», the record as it was', async () => {
      const id = await recordOf(OWNER);

      const res = await call('PUT', `/transactions/${id}`, bySession, { categoryId: randomUUID() });

      expect(res.status).toBe(404);
      expect(res.body).toMatchObject({
        success: false,
        error: { code: 'NOT_FOUND', message: expect.stringMatching(/^Category not found: /), context: { resource: 'category' } },
      });
      expect(await transactionModule.getRepository().findById(id)).toMatchObject({ id, category: 'Кафе' });
    });
  });

  it('never writes the token to the log, on the ping, a refusal or a route that ignores it', async () => {
    const lines: string[] = [];
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      jest.spyOn(winstonLogger, level).mockImplementation(((...args: unknown[]) => {
        lines.push(util.inspect(args, { depth: 10 }));
        return winstonLogger;
      }) as never);
    }
    const routes = await recordsRoutes();

    for (const headers of [byToken, { 'X-Shortcut-Capture-Token': `${TOKEN}x` }, { ...byToken, 'X-Shortcut-User-Id': String(OTHER) }]) {
      await call('GET', '/quick-capture/ping', headers);
      for (const [method, url, body] of routes) await call(method, url, headers, body);
      await call('POST', '/transactions', headers, { amount: 1 });
    }

    expect(lines.length).toBeGreaterThan(0);
    const logged = lines.join('\n');
    // No eight characters of it in a row: neither the token nor a piece of it
    for (let start = 0; start + 8 <= TOKEN.length; start++) expect(logged).not.toContain(TOKEN.slice(start, start + 8));
  });
});
