import 'reflect-metadata';
import express from 'express';
import http from 'http';
import { telegramAccess } from '../src/shared/domain/access/telegramAccess';
import { MIN_PRODUCTION_SHORTCUT_TOKEN_LENGTH } from '../src/shared/domain/access/shortcutCaptureAccess';
import { AppConfig } from '../src/shared/infrastructure/config/appConfig';
import { buildServer } from '../src/delivery/web/express/expressServer';
import { ProcessTextInputUseCase } from '../src/modules/voiceProcessing/application/processTextInput';
import { TranscriptionService } from '../src/modules/voiceProcessing/domain/transcriptionService';
import { QuickCaptureService } from '../src/modules/quickCapture/application/quickCaptureService';
import { QuickCaptureModule } from '../src/modules/quickCapture/quickCaptureModule';
import { UserModule } from '../src/modules/user/userModule';
import { SqliteUserRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserRepository';
import { SqliteUserSettingsRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserSettingsRepository';
import { resolveUserIdToUUID } from '../src/shared/application/helpers/userIdResolver';
import { prepareDatabaseOnce, TestDatabase } from './helpers/testDatabase';
import { recordsOn } from './helpers/records';
import { listenOnLoopback } from './helpers/testServer';
import { todayDateOnly } from '../src/shared/domain/dates/dateOnly';

/**
 * #655: POST /api/quick-capture/record — a ready record of the iOS app (a quick chip of a frequent expense, «Повторить»
 * of #663), on the live instance by the owner's Shortcut token, as a phrase and a payment are. Written exactly as it
 * came: the category and the account are the user's choice, nothing is parsed or guessed.
 */

const OWNER = '900000655';
const OTHER_ALLOWED = '111';
const TOKEN = 'r'.repeat(MIN_PRODUCTION_SHORTCUT_TOKEN_LENGTH + 8);
const CLIENT_ID = '7a1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b';

const unusedModule = new Proxy({}, { get: () => () => ({}) }) as any;

describe('POST /api/quick-capture/record (#655)', () => {
  const saved = {
    NODE_ENV: process.env.NODE_ENV,
    SHORTCUT_CAPTURE_TOKEN: process.env.SHORTCUT_CAPTURE_TOKEN,
    SHORTCUT_CAPTURE_OWNER: process.env.SHORTCUT_CAPTURE_OWNER,
  };
  let db: TestDatabase;
  let server: http.Server;
  let baseUrl: string;
  let openAI: { analyzeInput: jest.Mock; categoryOfMerchant: jest.Mock };
  let records: ReturnType<typeof recordsOn>;
  let cafe: { id: string; name: string };
  let hiddenId: string;
  let card: { id: string };

  const migrated = prepareDatabaseOnce();

  beforeEach(async () => {
    process.env.NODE_ENV = 'production';
    process.env.SHORTCUT_CAPTURE_TOKEN = TOKEN;
    process.env.SHORTCUT_CAPTURE_OWNER = OWNER;
    jest.replaceProperty(AppConfig, 'TELEGRAM_ACCESS', telegramAccess([OWNER, OTHER_ALLOWED]));

    db = await migrated.open();
    records = recordsOn(db.dataSource);
    openAI = { analyzeInput: jest.fn(), categoryOfMerchant: jest.fn() };
    const parser = openAI as unknown as TranscriptionService;
    const service = new QuickCaptureService(
      new ProcessTextInputUseCase(parser, records.create, undefined, records.catalog),
      records.repository,
      undefined,
      undefined,
      records.create
    );
    const userModule = new UserModule(new SqliteUserRepository(db.dataSource), new SqliteUserSettingsRepository(db.dataSource));

    const owner = await resolveUserIdToUUID(OWNER, userModule);
    const categories = await records.catalog.listForUser(owner);
    cafe = categories.find(category => category.presetKey === 'cafe')!;
    const hidden = categories.find(category => category.type === 'expense' && !category.isOther && category.id !== cafe.id)!;
    await db.dataSource.query('UPDATE categories SET is_hidden = 1 WHERE id = ?', [hidden.id]);
    hiddenId = hidden.id;
    [card] = await records.book.listForUser(owner);

    const app = express();
    app.use('/api', buildServer(unusedModule, userModule, undefined, new QuickCaptureModule(service)));
    ({ server, baseUrl } = await listenOnLoopback(app));
  });

  afterEach(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await db.close();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    jest.restoreAllMocks();
  });

  const chip = () => ({ amountMinor: 2_500_000, currency: 'UZS', categoryId: cafe.id, note: 'Кофе', accountId: card.id, clientId: CLIENT_ID });

  async function send(body: Record<string, unknown>, headers: Record<string, string> = { 'X-Shortcut-Capture-Token': TOKEN }) {
    const res = await fetch(`${baseUrl}/api/quick-capture/record`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  }

  async function written() {
    const rows = await db.dataSource.query(
      `SELECT u.telegram_id AS telegramId, t.source AS source, t.amount_minor AS amountMinor, t.currency AS currency,
              t.category_id AS categoryId, t.description AS note, t.account_id AS accountId, t.type AS type,
              t.date AS date, t."needsReview" AS needsReview, t.merchant AS merchant
       FROM transactions t JOIN users u ON u.id = t."userId" ORDER BY t.rowid`
    );
    return rows.map(({ merchant, ...row }: { telegramId: string; needsReview: number; merchant: string | null }) => ({
      ...row, telegramId: String(row.telegramId), needsReview: Boolean(row.needsReview), ...(merchant ? { merchant } : {}),
    }));
  }

  it('writes the record for the owner exactly as it came, as ios_shortcut, without the parser', async () => {
    const res = await send(chip());

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, message: 'Quick capture processed' });
    expect(res.body.data).toMatchObject({ status: 'saved', source: 'ios_shortcut', text: 'Кофе' });
    expect(res.body.data.transactions[0]).toMatchObject({
      amount: 25_000, amountMinor: 2_500_000, currency: 'UZS', categoryId: cafe.id, category: cafe.name,
      accountId: card.id, description: 'Кофе', date: todayDateOnly(), type: 'expense', needsReview: false,
    });
    expect(await written()).toEqual([{
      telegramId: OWNER, source: 'ios_shortcut', amountMinor: 2_500_000, currency: 'UZS', categoryId: cafe.id, note: 'Кофе',
      accountId: card.id, type: 'expense', date: todayDateOnly(), needsReview: false,
    }]);
    expect(openAI.analyzeInput).not.toHaveBeenCalled();
    expect(openAI.categoryOfMerchant).not.toHaveBeenCalled();
  });

  it('writes into a hidden category, without a note, on the default account when none is named', async () => {
    const res = await send({ ...chip(), categoryId: hiddenId, note: '  ', accountId: undefined });

    expect(res.status).toBe(200);
    expect(await written()).toEqual([expect.objectContaining({ categoryId: hiddenId, note: '', accountId: card.id })]);
  });

  it('writes an income too, for «Повторить» (#663)', async () => {
    const [{ id: owner }] = await db.dataSource.query('SELECT id FROM users');
    const salary = (await records.catalog.listForUser(owner)).find(category => category.type === 'income')!;

    const res = await send({ ...chip(), type: 'income', categoryId: salary.id, note: 'Аванс' });

    expect(res.status).toBe(200);
    expect(await written()).toEqual([expect.objectContaining({ type: 'income', categoryId: salary.id })]);
  });

  it('keeps the merchant of a repeated record (#663), runs of spaces made one', async () => {
    const res = await send({ ...chip(), note: '', merchant: '  KORZINKA   24 ' });

    expect(res.status).toBe(200);
    expect(res.body.data.transactions[0]).toMatchObject({ merchant: 'KORZINKA 24', description: '' });
    expect(await written()).toEqual([expect.objectContaining({ note: '', merchant: 'KORZINKA 24' })]);
  });

  it('writes no merchant when it is blank or absent', async () => {
    const res = await send({ ...chip(), merchant: '   ' });

    expect(res.status).toBe(200);
    expect(await written()).toEqual([expect.not.objectContaining({ merchant: expect.anything() })]);
  });

  it('dates the record by the day of capturedAt', async () => {
    const yesterday = new Date(Date.now() - 86_400_000);
    const res = await send({ ...chip(), capturedAt: yesterday.toISOString().replace(/\.\d{3}Z$/, 'Z') });

    expect(res.status).toBe(200);
    expect(res.body.data.transactions[0].date).not.toBe(todayDateOnly());
  });

  // #720: a part of a record split on the phone keeps the record's day, however old
  it('dates the record by `date` over capturedAt', async () => {
    const res = await send({ ...chip(), date: '2025-03-14' });

    expect(res.status).toBe(200);
    expect(res.body.data.transactions[0].date).toBe('2025-03-14');
  });

  it('a repeat with the same clientId answers with the first record and writes nothing', async () => {
    const first = await send(chip());
    const repeat = await send(chip());

    expect(repeat.status).toBe(200);
    expect(repeat.body.data.repeated).toBe(true);
    expect(repeat.body.data.transactions.map((t: { id: string }) => t.id)).toEqual(first.body.data.transactions.map((t: { id: string }) => t.id));
    expect(await written()).toHaveLength(1);
  });

  it.each([
    ['an amount as a string', { amountMinor: '2500000' }, 'amountMinor'],
    ['an amount with a fraction', { amountMinor: 25.5 }, 'amountMinor'],
    ['a zero amount', { amountMinor: 0 }, 'amountMinor'],
    ['an amount over the limit of a record', { amountMinor: 100_000_000_100 }, 'amountMinor'],
    ['a currency other than UZS and USD', { currency: 'EUR' }, 'currency'],
    ['a type other than expense and income', { type: 'transfer' }, 'type'],
    ['no category', { categoryId: undefined }, 'categoryId'],
    ['a note longer than 200 characters', { note: 'К'.repeat(201) }, 'note'],
    ['an account that is not a string', { accountId: 5 }, 'accountId'],
    ['a merchant longer than 200 characters', { merchant: 'K'.repeat(201) }, 'merchant'],
    ['a merchant that is not a string', { merchant: 24 }, 'merchant'],
    ['no clientId', { clientId: undefined }, 'clientId'],
    ['a capturedAt without a zone', { capturedAt: '2026-10-27T09:15:00' }, 'capturedAt'],
    ['a date that is not a day', { date: '2026-13-40' }, 'date'],
  ])('refuses %s with 400 and writes nothing', async (_why, change, field) => {
    const res = await send({ ...chip(), ...change });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'VALIDATION_ERROR', context: { field } });
    expect(await written()).toEqual([]);
  });

  // The phone's queue sends a 404 again, as a server without the route: a category or account deleted since the phone
  // saw it is a 400 — refused once, shown on «Записать»
  it.each([
    ['a category that is gone', { categoryId: 'gone-category' }, 'categoryId'],
    ['an account that is gone', { accountId: 'gone-account' }, 'accountId'],
  ])('refuses %s with 400, not 404', async (_why, change, field) => {
    const res = await send({ ...chip(), ...change });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'VALIDATION_ERROR', context: { field } });
    expect(await written()).toEqual([]);
  });

  it('answers a wrong token with 401 and a header naming someone else with 403, as for a phrase', async () => {
    const wrongToken = await send(chip(), { 'X-Shortcut-Capture-Token': `${TOKEN}x` });
    const someoneElse = await send(chip(), { 'X-Shortcut-Capture-Token': TOKEN, 'X-Shortcut-User-Id': OTHER_ALLOWED });

    expect(wrongToken).toMatchObject({ status: 401, body: { code: 'INVALID_SHORTCUT_TOKEN' } });
    expect(someoneElse).toMatchObject({ status: 403, body: { code: 'ACCESS_DENIED' } });
    expect(await written()).toEqual([]);
  });
});
