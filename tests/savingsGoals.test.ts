import { SavingsGoalBook } from '../src/modules/account/application/savingsGoals';
import { SqliteSavingsGoalRepository } from '../src/modules/account/infrastructure/SqliteSavingsGoalRepository';
import { createSavingsGoalRoutes } from '../src/modules/account/presentation/savingsGoalController';
import { AccountModule } from '../src/modules/account/accountModule';
import { UserModule } from '../src/modules/user/userModule';
import { SqliteUserRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserRepository';
import { prepareDatabaseOnce, TestDatabase } from './helpers/testDatabase';
import { recordsOn } from './helpers/records';
import { startTestServer, TestServer } from './helpers/testServer';

/** Roadmap №10: «Цели» — how much to save, by when; on an account of its own or put aside by hand. */
describe('savings goals (roadmap №10)', () => {
  let db: TestDatabase;
  let server: TestServer;
  let records: ReturnType<typeof recordsOn>;
  const migrated = prepareDatabaseOnce();

  beforeEach(async () => {
    db = await migrated.open();
    records = recordsOn(db.dataSource);
    const userModule = new UserModule(new SqliteUserRepository(db.dataSource));
    const goals = new SavingsGoalBook(new SqliteSavingsGoalRepository(db.dataSource), records.accountRepository);
    server = await startTestServer({ '/savings-goals': createSavingsGoalRoutes(goals, userModule) });
  });

  afterEach(async () => {
    await server.close();
    await db.close();
  });

  const as = (method: string, url: string, body?: unknown, user = 777) => server.request(method, url, { devUser: user, body });

  async function dollarAccount(): Promise<string> {
    await as('GET', '/api/savings-goals');
    const userId = (await db.dataSource.query('SELECT id FROM users LIMIT 1'))[0].id;
    const created = await new AccountModule(records.accountRepository, undefined, records.moveRepository)
      .getCreateAccountUseCase().execute({ userId, body: { name: 'Копилка', kind: 'cash', currency: 'USD' } });
    if (!created.success) throw created.error;
    return created.data.id;
  }

  it('creates by hand, changes what is saved, lists in order and deletes', async () => {
    const created = await as('POST', '/api/savings-goals', { name: '  Отпуск ', targetMinor: 1_000_000_000, dueOn: '2027-06-01' });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      name: 'Отпуск', targetMinor: 1_000_000_000, currency: 'UZS', accountId: null, savedMinor: 0, dueOn: '2027-06-01',
    });
    const id = created.body.data.id;
    await as('POST', '/api/savings-goals', { name: 'Ноутбук', targetMinor: 1_500_000_000 });

    const saved = await as('PATCH', `/api/savings-goals/${id}`, { savedMinor: 250_000_000, dueOn: null });
    expect(saved.body.data).toMatchObject({ savedMinor: 250_000_000, dueOn: null });

    const list = await as('GET', '/api/savings-goals');
    expect(list.body.data.map((goal: { name: string }) => goal.name)).toEqual(['Отпуск', 'Ноутбук']);

    expect((await as('DELETE', `/api/savings-goals/${id}`)).status).toBe(200);
    expect((await as('GET', '/api/savings-goals')).body.data).toHaveLength(1);
    expect((await as('DELETE', `/api/savings-goals/${id}`)).status).toBe(404);
  });

  it('with an account takes its currency; saved by hand is refused then, and the account must be the user’s', async () => {
    const account = await dollarAccount();
    const created = await as('POST', '/api/savings-goals', { name: 'Машина', targetMinor: 1_000_000, accountId: account });
    expect(created.body.data).toMatchObject({ currency: 'USD', accountId: account, savedMinor: 0 });
    const id = created.body.data.id;

    expect((await as('PATCH', `/api/savings-goals/${id}`, { savedMinor: 100 })).status).toBe(400);
    const unlinked = await as('PATCH', `/api/savings-goals/${id}`, { accountId: null, savedMinor: 100 });
    expect(unlinked.body.data).toMatchObject({ accountId: null, savedMinor: 100 });

    expect((await as('POST', '/api/savings-goals', { name: 'Чужое', targetMinor: 1, accountId: account }, 778)).status).toBe(404);
    expect((await as('PATCH', `/api/savings-goals/${id}`, { name: 'Не моя' }, 778)).status).toBe(404);
  });

  it('refuses a goal without a name or a target, other fields, and wrong amounts and dates', async () => {
    expect((await as('POST', '/api/savings-goals', { targetMinor: 100 })).status).toBe(400);
    expect((await as('POST', '/api/savings-goals', { name: 'X' })).status).toBe(400);
    expect((await as('POST', '/api/savings-goals', { name: 'X', targetMinor: 0 })).status).toBe(400);
    expect((await as('POST', '/api/savings-goals', { name: 'X', targetMinor: 1.5 })).status).toBe(400);
    expect((await as('POST', '/api/savings-goals', { name: 'X', targetMinor: 100, dueOn: '2027-02-30' })).status).toBe(400);
    expect((await as('POST', '/api/savings-goals', { name: 'X', targetMinor: 100, color: 'mint' })).status).toBe(400);
    expect((await as('POST', '/api/savings-goals', { name: 'X', targetMinor: 100, currency: 'EUR' })).status).toBe(400);
    expect((await as('GET', '/api/savings-goals')).body.data).toEqual([]);
    expect((await server.request('GET', '/api/savings-goals')).status).toBe(401);
  });
});
