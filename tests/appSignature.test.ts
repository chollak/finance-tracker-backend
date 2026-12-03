import 'reflect-metadata';
import { EventEmitter } from 'events';
import express, { NextFunction, Request, Response, Router } from 'express';
import { DataSource } from 'typeorm';
import { telegramAccess } from '../src/shared/domain/access/telegramAccess';
import { AppConfig } from '../src/shared/infrastructure/config/appConfig';
import { buildServer } from '../src/delivery/web/express/expressServer';
import { createAppSignatureMiddleware } from '../src/delivery/web/express/middleware/appSignatureMiddleware';
import { APP_SIGNATURE_LIMITS, parseAppSignatureExpiry } from '../src/modules/user/domain/appSignature';
import { UserModule } from '../src/modules/user/userModule';
import { SqliteUserRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserRepository';
import { SqliteUserSettingsRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserSettingsRepository';
import { SqliteAppSignatureRepository } from '../src/modules/user/infrastructure/persistence/SqliteAppSignatureRepository';
import { TransactionModule } from '../src/modules/transaction/transactionModule';
import { CategoryModule } from '../src/modules/category/categoryModule';
import { SqliteCategoryRepository } from '../src/modules/category/infrastructure/SqliteCategoryRepository';
import { QuickCaptureModule } from '../src/modules/quickCapture/quickCaptureModule';
import { findSchemaDrift } from '../src/shared/infrastructure/database/migrationRunner';
import { DatabaseFile, prepareDatabaseOnce } from './helpers/testDatabase';
import { recordsOn } from './helpers/records';
import { listenOnLoopback, LoopbackServer } from './helpers/testServer';
import { signedInitData } from './helpers/telegramInitData';

/**
 * #450: the iOS build is signed with a free Apple ID and lives 7 days. The app reads when its signature expires from
 * `embedded.mobileprovision` and sends it with the requests that carry its token (`X-App-Signature-Expires`); the server
 * keeps the last date of the token's owner, for the bot to remind the day before.
 */

const NOW = new Date('2026-12-02T09:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

describe('the signature date the iOS app sends (#450)', () => {
  describe('parseAppSignatureExpiry', () => {
    it('takes an ISO 8601 time with a zone, as the app writes it', () => {
      expect(parseAppSignatureExpiry('2026-12-09T10:15:00Z', NOW)).toEqual(new Date('2026-12-09T10:15:00Z'));
      expect(parseAppSignatureExpiry('2026-12-09T15:15:00+05:00', NOW)).toEqual(new Date('2026-12-09T10:15:00Z'));
      expect(parseAppSignatureExpiry('  2026-12-09T10:15:00.500Z ', NOW)).toEqual(new Date('2026-12-09T10:15:00.500Z'));
    });

    it.each([
      ['nothing', undefined],
      ['empty', ''],
      ['a word', 'завтра'],
      ['a day without a time', '2026-12-09'],
      ['a time without a zone', '2026-12-09T10:15:00'],
      ['a day that does not exist', '2026-02-30T10:15:00Z'],
      ['two headers joined', '2026-12-09T10:15:00Z, 2026-12-10T10:15:00Z'],
      ['an array', ['2026-12-09T10:15:00Z']],
      ['a number', 1765275300],
    ])('refuses %s', (_name, value) => {
      expect(parseAppSignatureExpiry(value, NOW)).toBeNull();
    });

    it('refuses a date too far from the server’s clock: a wrong phone clock or not a signature', () => {
      const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
      expect(parseAppSignatureExpiry(at(APP_SIGNATURE_LIMITS.aheadMs), NOW)).not.toBeNull();
      expect(parseAppSignatureExpiry(at(APP_SIGNATURE_LIMITS.aheadMs + DAY), NOW)).toBeNull();
      expect(parseAppSignatureExpiry(at(-APP_SIGNATURE_LIMITS.behindMs), NOW)).not.toBeNull();
      expect(parseAppSignatureExpiry(at(-APP_SIGNATURE_LIMITS.behindMs - DAY), NOW)).toBeNull();
    });
  });

  describe('createAppSignatureMiddleware', () => {
    type Remember = (telegramId: string, expiresAt: Date) => Promise<void>;

    /** One request through the middleware; `signIn` plays the route's sign-in, which runs after it. */
    function run(header: string | undefined, signIn: (req: Request) => void, remember: jest.MockedFunction<Remember>) {
      const req = { headers: header === undefined ? {} : { 'x-app-signature-expires': header } } as unknown as Request;
      const res = new EventEmitter() as unknown as Response;
      const next = jest.fn() as NextFunction;
      createAppSignatureMiddleware(remember, () => NOW)(req, res, next);
      expect(next).toHaveBeenCalledTimes(1);
      signIn(req);
      (res as unknown as EventEmitter).emit('finish');
    }

    const byToken = (req: Request) => { req.appTokenOwner = '900000450'; };
    const byInitData = (req: Request) => { req.telegramUser = { id: 900000450, first_name: '' }; };

    it('keeps the date of a request the token signed in, after the answer', () => {
      const remember = jest.fn<Promise<void>, Parameters<Remember>>().mockResolvedValue();
      run('2026-12-09T10:15:00Z', byToken, remember);
      expect(remember).toHaveBeenCalledWith('900000450', new Date('2026-12-09T10:15:00Z'));
    });

    it('ignores the header without the token: initData does not set it, nor a refused token', () => {
      const remember = jest.fn<Promise<void>, Parameters<Remember>>().mockResolvedValue();
      run('2026-12-09T10:15:00Z', byInitData, remember);
      run('2026-12-09T10:15:00Z', () => undefined, remember);
      expect(remember).not.toHaveBeenCalled();
    });

    it('ignores a wrong date and a request without one', () => {
      const remember = jest.fn<Promise<void>, Parameters<Remember>>().mockResolvedValue();
      run('скоро', byToken, remember);
      run(undefined, byToken, remember);
      expect(remember).not.toHaveBeenCalled();
    });

    it('a failed write changes nothing for the request: it is logged, not thrown', async () => {
      const remember = jest.fn<Promise<void>, Parameters<Remember>>().mockRejectedValue(new Error('SQLITE_BUSY'));
      run('2026-12-09T10:15:00Z', byToken, remember);
      await expect(remember.mock.results[0].value).rejects.toThrow('SQLITE_BUSY');
      // The middleware caught it: an unhandled rejection would fail the suite
      await new Promise(resolve => setImmediate(resolve));
    });
  });

  describe('stored for the user', () => {
    let db: DatabaseFile;
    let ds: DataSource;
    let userModule: UserModule;

    const migrated = prepareDatabaseOnce();

    beforeEach(async () => {
      db = migrated.newFile();
      ds = await db.open();
      userModule = new UserModule(
        new SqliteUserRepository(ds),
        new SqliteUserSettingsRepository(ds),
        new SqliteAppSignatureRepository(ds)
      );
    });

    afterEach(() => db.remove());

    it('the migration makes the table the entity describes, and reverting it removes the table', async () => {
      expect(await findSchemaDrift(ds)).toEqual([]);
      // The migrations after it go first
      const lastName = async () => (await ds.query(`SELECT "name" FROM "migrations" ORDER BY "id" DESC LIMIT 1`))[0].name;
      while (await lastName() !== 'AppSignatures1762800000000') await ds.undoLastMigration({ transaction: 'each' });

      await ds.undoLastMigration({ transaction: 'each' });
      expect(await ds.query(`SELECT name FROM sqlite_master WHERE name = 'app_signatures'`)).toEqual([]);
      await ds.runMigrations({ transaction: 'each' });
      expect(await findSchemaDrift(ds)).toEqual([]);
    });

    it('keeps the last date of the token’s owner, one row per user', async () => {
      await userModule.rememberAppSignature('900000450', new Date('2026-12-09T10:15:00Z'));
      await userModule.rememberAppSignature('900000450', new Date('2026-12-16T11:00:00Z'));
      await userModule.rememberAppSignature('900000451', new Date('2026-12-10T08:00:00Z'));

      const owner = await userModule.getGetOrCreateUserUseCase().execute({ telegramId: '900000450' });
      const signatures = await userModule.listAppSignatures();
      expect(signatures.map(({ user, expiresAt }) => [user.telegramId, expiresAt]).sort()).toEqual([
        ['900000450', '2026-12-16T11:00:00.000Z'],
        ['900000451', '2026-12-10T08:00:00.000Z'],
      ]);
      expect(signatures.find(({ user }) => user.id === owner.id)).toBeDefined();
      expect(await ds.query(`SELECT COUNT(*) AS count FROM "app_signatures"`)).toEqual([{ count: 2 }]);
    });

    it('does not write the same date again: every request of the app carries it', async () => {
      await userModule.rememberAppSignature('900000450', new Date('2026-12-09T10:15:00Z'));
      await ds.query(`UPDATE "app_signatures" SET "updated_at" = '2026-12-01 00:00:00'`);

      await userModule.rememberAppSignature('900000450', new Date('2026-12-09T10:15:00Z'));

      expect(await ds.query(`SELECT "updated_at" FROM "app_signatures"`)).toEqual([{ updated_at: '2026-12-01 00:00:00' }]);
    });
  });

  describe('through the API', () => {
    const OWNER = 900000450;
    const TOKEN = 'i450Kq7Lm2Vz9Rk4Tw8Jp3Nc6Hy5Gb1Df0SuEa';
    const BOT_TOKEN = 'test-bot-token-450';
    const unusedModule = new Proxy({}, { get: () => () => ({}) }) as any;
    const saved = {
      NODE_ENV: process.env.NODE_ENV,
      SHORTCUT_CAPTURE_TOKEN: process.env.SHORTCUT_CAPTURE_TOKEN,
      SHORTCUT_CAPTURE_OWNER: process.env.SHORTCUT_CAPTURE_OWNER,
    };
    let db: DatabaseFile;
    let userModule: UserModule;
    let api: LoopbackServer;
    let remember: jest.SpyInstance;

    const migrated = prepareDatabaseOnce();

    beforeEach(async () => {
      process.env.NODE_ENV = 'production';
      process.env.SHORTCUT_CAPTURE_TOKEN = TOKEN;
      process.env.SHORTCUT_CAPTURE_OWNER = String(OWNER);
      jest.replaceProperty(AppConfig, 'TELEGRAM_ACCESS', telegramAccess([String(OWNER)]));
      jest.replaceProperty(AppConfig, 'TG_BOT_API_KEY', BOT_TOKEN);

      db = migrated.newFile();
      const ds = await db.open();
      const records = recordsOn(ds);
      const transactionModule = new TransactionModule(records.repository);
      const categoryModule = new CategoryModule(new SqliteCategoryRepository(ds));
      transactionModule.setCategoryResolver(categoryModule.getCatalog());
      userModule = new UserModule(new SqliteUserRepository(ds), new SqliteUserSettingsRepository(ds), new SqliteAppSignatureRepository(ds));
      remember = jest.spyOn(userModule, 'rememberAppSignature');
      const quickCapture = { getQuickCaptureService: () => unusedModule } as unknown as QuickCaptureModule;

      const router: Router = buildServer(transactionModule, userModule, unusedModule, quickCapture, { categoryModule });
      const app = express();
      app.use('/api', router);
      api = await listenOnLoopback(app);
    });

    afterEach(async () => {
      await api.close();
      await db.remove();
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      jest.restoreAllMocks();
    });

    async function call(method: string, url: string, headers: Record<string, string>, body?: unknown): Promise<number> {
      const res = await fetch(`${api.baseUrl}/api${url}`, {
        method,
        headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      await res.text();
      return res.status;
    }

    /** The date stored for the owner once every write the requests started is done. */
    async function storedDate(): Promise<string | null> {
      await Promise.all(remember.mock.results.map(result => result.value));
      const signatures = await userModule.listAppSignatures();
      return signatures.find(({ user }) => user.telegramId === String(OWNER))?.expiresAt ?? null;
    }

    const expires = '2026-12-09T10:15:00Z';

    it('«Проверить связь» with the token keeps the date (#464)', async () => {
      const status = await call('GET', '/quick-capture/ping', { 'X-Shortcut-Capture-Token': TOKEN, 'X-App-Signature-Expires': expires });
      expect(status).toBe(200);
      expect(await storedDate()).toBe('2026-12-09T10:15:00.000Z');
    });

    it('a records route does not: the token signs in nowhere there since #464', async () => {
      const status = await call('GET', '/categories', { 'X-Shortcut-Capture-Token': TOKEN, 'X-App-Signature-Expires': expires });
      expect(status).toBe(401);
      expect(remember).not.toHaveBeenCalled();
    });

    it('a capture with the token keeps it too, even when the capture itself is refused', async () => {
      const status = await call('POST', '/quick-capture', { 'X-Shortcut-Capture-Token': TOKEN, 'X-App-Signature-Expires': expires }, { text: '' });
      expect(status).toBe(400);
      expect(await storedDate()).toBe('2026-12-09T10:15:00.000Z');
    });

    it('a wrong date is ignored, the request answers as without it', async () => {
      const status = await call('GET', '/quick-capture/ping', { 'X-Shortcut-Capture-Token': TOKEN, 'X-App-Signature-Expires': 'tomorrow' });
      expect(status).toBe(200);
      expect(remember).not.toHaveBeenCalled();
      expect(await storedDate()).toBeNull();
    });

    it('only the token sets it: not initData, not a wrong token', async () => {
      const initData = { Authorization: `tma ${signedInitData(OWNER, BOT_TOKEN)}`, 'X-App-Signature-Expires': expires };
      expect(await call('GET', '/categories', initData)).toBe(200);
      expect(await call('GET', '/quick-capture/ping', { 'X-Shortcut-Capture-Token': 'wrong', 'X-App-Signature-Expires': expires })).toBe(401);
      expect(remember).not.toHaveBeenCalled();
    });
  });
});
