import { StatementImportModule } from '../src/modules/statementImport/statementImportModule';
import { createStatementRoutes } from '../src/modules/statementImport/presentation/statementController';
import { StatementReviewSources } from '../src/modules/statementImport/domain/reviewSources';
import { StatementImportLedger } from '../src/modules/statementImport/domain/statementLedger';
import { REVIEW_LIMITS } from '../src/modules/statementImport/domain/reviewRequest';
import { Account } from '../src/modules/account/domain/account';
import { UserModule } from '../src/modules/user/userModule';
import { startTestServer, TestServer } from './helpers/testServer';

/**
 * #625: `POST /api/statements/review` — the operations of the parsed files and the account of each card in, the
 * groups out. Signed in as everywhere; a card mapped to someone else's account is 404; a body that is not the shape
 * of the review is 400. Nothing is written: the sources only read.
 */

const TELEGRAM_ID = 597843119;
const OWNER = 'owner-uuid';

const account = (id: string, userId = OWNER): Account => ({
  id, userId, name: 'Карта TBC', kind: 'card', currency: 'UZS', openingBalanceMinor: 0, openingDate: '2026-01-01', openingAt: null,
  isHidden: false, sortOrder: 0,
});

const operation = (extra: Record<string, unknown> = {}) => ({
  source: 'tbc', externalId: 'tbc:4000000001', cardLast4: '4821', occurredAt: '2026-11-21T10:00:00+05:00', amountMinor: 18640000,
  currency: 'UZS', direction: 'debit', kind: 'purchase', merchant: 'KORZINKA', pending: false, status: 'completed', statusLabel: '',
  ...extra,
});

describe('POST /api/statements/review (#625)', () => {
  let server: TestServer;
  const accounts = jest.fn(async (userId: string) => (userId === OWNER ? [account('a-tbc')] : []));
  const sources: StatementReviewSources = {
    accounts,
    records: async () => [{
      id: 'r1', userId: OWNER, accountId: 'a-tbc', amount: 186400, amountMinor: 18640000, currency: 'UZS', type: 'expense',
      date: '2026-11-21', createdAt: '2026-11-21T05:01:00.000Z', source: 'apple_pay', merchant: 'KORZINKA', category: 'Продукты',
      categoryId: 'c1', description: 'KORZINKA',
    }],
    moves: async () => [],
    categories: async () => [],
    learnedMerchants: async () => new Map(),
  };
  const userModule = {
    getGetOrCreateUserUseCase: () => ({ execute: jest.fn().mockResolvedValue({ id: OWNER }) }),
  } as unknown as UserModule;

  beforeAll(async () => {
    const module = StatementImportModule.create({ review: sources });
    // No database here: nothing was written by an earlier commit (#626)
    jest.spyOn(module.getImportLedger(), 'findImported').mockResolvedValue(new Map());
    jest.spyOn(module.getImportLedger() as Required<StatementImportLedger>, 'linkedRecordOperations').mockResolvedValue(new Map());
    server = await startTestServer({ '/statements': createStatementRoutes(module, userModule) });
  });

  afterAll(async () => {
    await server.close();
  });

  const review = (body: unknown) => server.request('POST', '/api/statements/review', { body, devUser: TELEGRAM_ID });

  it('answers the groups of the operations', async () => {
    const res = await review({
      operations: [operation(), operation({ externalId: 'tbc:4000000002', status: 'pending', statusLabel: 'Ожидается' })],
      cards: [{ cardLast4: '4821', accountId: 'a-tbc' }],
    });
    expect(res.status).toBe(200);
    expect(res.body.data.already).toEqual([
      expect.objectContaining({ accountId: 'a-tbc', match: { kind: 'record', id: 'r1', source: 'apple_pay', by: 'time' } }),
    ]);
    expect(res.body.data.skip).toEqual([expect.objectContaining({ reason: 'pending' })]);
    expect(res.body.data.summary).toMatchObject({ operations: 2, from: '2026-11-21', to: '2026-11-21' });
    // The rows that found something, beside what they found (#636, #635): the client shows both
    expect(res.body.data.summary.already).toMatchObject({ count: 1, rows: 1, sources: ['apple_pay'] });
    expect(accounts).toHaveBeenCalledWith(OWNER);
  });

  it('a card mapped to an account that is not the user\'s is 404, as on the routes of accounts', async () => {
    const res = await review({ operations: [operation()], cards: [{ cardLast4: '4821', accountId: 'someone-elses' }] });
    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', context: { resource: 'account' } });
  });

  it('a body that is not a review is 400 with the field', async () => {
    const cases: Array<[unknown, string]> = [
      [{ cards: [] }, 'operations'],
      [{ operations: [], cards: [] }, 'operations'],
      [{ operations: [operation({ amountMinor: -5 })], cards: [] }, 'operations[0].amountMinor'],
      [{ operations: [operation({ occurredAt: '21.11.2026 10:00' })], cards: [] }, 'operations[0].occurredAt'],
      [{ operations: [operation({ kind: 'gift' })], cards: [] }, 'operations[0].kind'],
      [{ operations: [operation({ cardLast4: '446613******4821' })], cards: [] }, 'operations[0].cardLast4'],
      [{ operations: [operation()], cards: [{ cardLast4: '48', accountId: 'a-tbc' }] }, 'cards[0]'],
      [{ operations: [operation()], cards: [{ cardLast4: '4821', accountId: 'a-tbc' }, { cardLast4: '4821', accountId: 'a-tbc' }] }, 'cards[1].cardLast4'],
      [{ operations: Array.from({ length: REVIEW_LIMITS.operations + 1 }, () => ({})), cards: [] }, 'operations'],
    ];
    for (const [body, field] of cases) {
      const res = await review(body);
      expect({ field, status: res.status, code: res.body.error?.code }).toEqual({ field, status: 400, code: 'VALIDATION_ERROR' });
      expect(res.body.error.context.field).toBe(field);
    }
  });

  it('without a sign-in is 401', async () => {
    const res = await server.request('POST', '/api/statements/review', { body: { operations: [operation()], cards: [] } });
    expect(res.status).toBe(401);
  });
});
