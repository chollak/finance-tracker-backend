import 'reflect-metadata';
import { prepareDatabaseOnce, TestDatabase } from './helpers/testDatabase';
import { startTestServer, TestServer } from './helpers/testServer';
import { resetSharedRateLimiters } from '../src/delivery/web/express/middleware/rateLimitMiddleware';
import { createSubscriptionRoutes } from '../src/delivery/web/express/routes/subscriptionRoutes';
import { SubscriptionModule } from '../src/modules/subscription/subscriptionModule';
import { SqliteSubscriptionRepository } from '../src/modules/subscription/infrastructure/SqliteSubscriptionRepository';
import { SqliteUsageLimitRepository } from '../src/modules/subscription/infrastructure/SqliteUsageLimitRepository';
import { UserModule } from '../src/modules/user/userModule';
import { SqliteUserRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserRepository';

/**
 * #256 (beyond its DoD): the body of the admin grant `POST /api/subscription/grant` is checked after the admin and
 * before the target is resolved — resolving creates the user on first contact, so a refused grant adds no subscription
 * and no user. `durationDays` is a whole number of days from 1 to 3650: before, any value went into the date (`0` became
 * 30 days, `-5` a subscription expired at birth, `"abc"` an invalid date), now anything else is `400 VALIDATION_ERROR`;
 * without it the gift is 30 days, as before. Who granted is the signed-in admin's Telegram id (#320): `grantedBy` of
 * the body is not read — before, it was a required text anyone could fill with any name. Someone who is not the admin learns nothing of the body: 401 or 403 first. Real SQLite, real routes.
 */

const ADMIN = 131256000;
const TARGET = '131256001';
const NOT_ADMIN = 131256002;
const DAY_MS = 24 * 60 * 60 * 1000;

let db: TestDatabase;
let server: TestServer;
let admins: string | undefined;

const migrated = prepareDatabaseOnce();

beforeEach(async () => {
  db = await migrated.open();
  const users = new UserModule(new SqliteUserRepository(db.dataSource));
  const subscriptionModule = new SubscriptionModule(
    new SqliteSubscriptionRepository(db.dataSource),
    new SqliteUsageLimitRepository(db.dataSource),
    { exists: (userId: string) => users.exists(userId) },
    { freeLimitsEnabled: false }
  );
  server = await startTestServer({ '/subscription': createSubscriptionRoutes(subscriptionModule, users) });
  admins = process.env.ADMIN_TELEGRAM_IDS;
  process.env.ADMIN_TELEGRAM_IDS = String(ADMIN);
});

afterEach(async () => {
  process.env.ADMIN_TELEGRAM_IDS = admins;
  await server.close();
  await db.close();
});

/**
 * One grant, as the admin unless `devUser` says otherwise (`null`: not signed in); the admin limit is 5 requests a
 * window, so each starts with empty counters.
 */
async function grant(body: Record<string, unknown>, devUser: number | null = ADMIN): Promise<{ status: number; body: any }> {
  await resetSharedRateLimiters();
  return server.request('POST', '/api/subscription/grant', {
    devUser: devUser ?? undefined,
    body: { userId: TARGET, grantedBy: 'admin', ...body },
  });
}

const count = async (sql: string, params: unknown[] = []) => Number((await db.dataSource.query(sql, params))[0].n);

/** Neither a subscription nor the target's `users` row: what a refused grant leaves. */
async function expectNothingAdded(): Promise<void> {
  expect(await count(`SELECT COUNT(*) AS n FROM subscriptions`)).toBe(0);
  expect(await count(`SELECT COUNT(*) AS n FROM users WHERE telegram_id = ?`, [TARGET])).toBe(0);
}

/** Days between the start and the end of the subscription the grant answered with. */
function daysOf(response: { body: any }): number {
  const { startDate, endDate } = response.body.data.subscription;
  return (new Date(endDate).getTime() - new Date(startDate).getTime()) / DAY_MS;
}

describe('the body of the admin grant (#256)', () => {
  it.each([
    ['zero', 0],
    ['negative', -5],
    ['a fraction', 1.5],
    ['a number in a string', '30'],
    ['a word', 'abc'],
    ['over ten years', 3651],
    ['a boolean', true],
    ['an array', [7]],
    ['an object', {}],
  ])('refuses %s with 400 VALIDATION_ERROR, adding no subscription and no user', async (_name, durationDays) => {
    const response = await grant({ durationDays });

    expect({ status: response.status, code: response.body?.error?.code }).toEqual({ status: 400, code: 'VALIDATION_ERROR' });
    await expectNothingAdded();
  });

  it('refuses a bad durationDays for a lifetime grant too: the body is wrong either way', async () => {
    const response = await grant({ isLifetime: true, durationDays: 0 });

    expect({ status: response.status, code: response.body?.error?.code }).toEqual({ status: 400, code: 'VALIDATION_ERROR' });
    await expectNothingAdded();
  });

  // #320: who granted is the admin who signed in, not a text of the body — the body's `grantedBy` is not read
  it.each([
    ['without grantedBy', { grantedBy: undefined }],
    ['with grantedBy empty', { grantedBy: '' }],
    ['with grantedBy null', { grantedBy: null }],
    ['with someone else named in grantedBy', { grantedBy: String(NOT_ADMIN) }],
    ['with grantedBy that is not a string', { grantedBy: { id: NOT_ADMIN } }],
  ])('a grant %s is recorded as granted by the signed-in admin', async (_name, body) => {
    const response = await grant(body);

    expect(response.status).toBe(200);
    expect(response.body.data.subscription.grantedBy).toBe(String(ADMIN));
    const rows = await db.dataSource.query(`SELECT granted_by FROM subscriptions`);
    expect(rows).toEqual([{ granted_by: String(ADMIN) }]);
  });

  it('answers someone who is not the admin 403, and no one signed in 401, before looking at the body', async () => {
    const notAdmin = await grant({ durationDays: 0 }, NOT_ADMIN);
    const signedOut = await grant({ durationDays: 0 }, null);

    expect([notAdmin.status, signedOut.status]).toEqual([403, 401]);
    await expectNothingAdded();
  });

  it.each([1, 3650])('gives a gift of %i days', async (durationDays) => {
    const response = await grant({ durationDays });

    expect(response.status).toBe(200);
    expect(daysOf(response)).toBe(durationDays);
  });

  it.each([
    ['without durationDays', {}],
    ['with durationDays null', { durationDays: null }],
  ])('gives a gift of 30 days %s, as before', async (_name, body) => {
    const response = await grant(body);

    expect(response.status).toBe(200);
    expect(daysOf(response)).toBe(30);
    expect(response.body.data.subscription.priceStars).toBe(0);
  });
});
