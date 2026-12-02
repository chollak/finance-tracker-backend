import 'reflect-metadata';
import express from 'express';
import { buildServer } from '../src/delivery/web/express/expressServer';
import { TransactionModule } from '../src/modules/transaction/transactionModule';
import { CategoryModule } from '../src/modules/category/categoryModule';
import { SqliteCategoryRepository } from '../src/modules/category/infrastructure/SqliteCategoryRepository';
import { AccountModule } from '../src/modules/account/accountModule';
import { UserModule } from '../src/modules/user/userModule';
import { SqliteUserRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserRepository';
import { SqliteUserSettingsRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserSettingsRepository';
import { CategoryLessons } from '../src/modules/transaction/domain/categoryLessons';
import { todayDateOnly } from '../src/shared/domain/dates/dateOnly';
import { prepareDatabaseOnce, TestDatabase } from './helpers/testDatabase';
import { recordsOn } from './helpers/records';
import { listenOnLoopback, LoopbackServer } from './helpers/testServer';

/**
 * #480: `PUT /api/transactions/:id` with `expected` (ios-offline-sync.md, section 4). An edit made on the phone without
 * a connection carries what the phone saw; the server writes a group of fields only if it still holds what the phone
 * saw, or already holds the new values; otherwise the group stays whole and comes back in `conflicts`.
 */

const OWNER = 900000482;
const today = todayDateOnly();
const unusedModule = new Proxy({}, { get: () => () => ({}) }) as any;

describe('PUT /api/transactions/:id with expected (#480)', () => {
  const migrated = prepareDatabaseOnce();
  let db: TestDatabase;
  let transactionModule: TransactionModule;
  let userModule: UserModule;
  let lessons: { learnCategory: jest.Mock; unlearnRecord: jest.Mock };
  let api: LoopbackServer;

  beforeEach(async () => {
    db = await migrated.open();
    const records = recordsOn(db.dataSource);
    transactionModule = new TransactionModule(records.repository);
    const categoryModule = new CategoryModule(new SqliteCategoryRepository(db.dataSource));
    const accountModule = new AccountModule(records.accountRepository, undefined, records.moveRepository);
    userModule = new UserModule(new SqliteUserRepository(db.dataSource), new SqliteUserSettingsRepository(db.dataSource));
    transactionModule.setCategoryResolver(categoryModule.getCatalog());
    transactionModule.setAccountResolver(accountModule.getBook());
    lessons = { learnCategory: jest.fn(async () => undefined), unlearnRecord: jest.fn(async () => undefined) };
    transactionModule.setCategoryLessons(lessons as CategoryLessons);
    accountModule.getBook().setDefaultAccountSource(userId => userModule.defaultAccountId(userId));
    accountModule.setRecordSource({ recordsOf: (userId, accountId) => transactionModule.recordsOfAccount(userId, accountId) });

    const router = buildServer(
      transactionModule, userModule, unusedModule, unusedModule,
      { categoryModule, accountModule, fxModule: unusedModule, exportModule: unusedModule, auditModule: unusedModule }
    );
    const server = express();
    server.use('/api', router);
    api = await listenOnLoopback(server);
  });

  afterEach(async () => {
    await api.close();
    await db.close();
    jest.restoreAllMocks();
  });

  async function call(method: string, url: string, body?: unknown): Promise<{ status: number; body: any }> {
    const res = await fetch(`${api.baseUrl}/api${url}`, {
      method,
      headers: { 'X-Dev-User-Id': String(OWNER), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  const put = (id: string, body: unknown) => call('PUT', `/transactions/${id}`, body);
  const stored = async (id: string) => (await transactionModule.getRepository().findById(id))!;

  async function categoryIdOf(name: string, type: 'expense' | 'income' = 'expense'): Promise<string> {
    const categories = (await call('GET', '/categories')).body.data as Array<{ id: string; name: string; type: string }>;
    return categories.find(category => category.name === name && category.type === type)!.id;
  }

  async function record(overrides: Record<string, unknown> = {}): Promise<string> {
    const userId = (await userModule.getGetOrCreateUserUseCase().execute({ telegramId: String(OWNER) })).id;
    const created = await transactionModule.getCreateTransactionUseCase().execute({
      userId, amount: 25000, type: 'expense', category: 'Кафе', description: 'кофе', merchant: 'Bon', date: today, ...overrides,
    } as never);
    if (!created.success) throw created.error;
    return created.data;
  }

  /** What the phone saw of every field, as the server holds it now. */
  async function seen(id: string): Promise<Record<string, unknown>> {
    const r = await stored(id);
    return {
      amountMinor: r.amountMinor, currency: r.currency, accountId: r.accountId, type: r.type, semanticType: r.semanticType,
      categoryId: r.categoryId, needsReview: r.needsReview, description: r.description, merchant: r.merchant ?? null, date: r.date,
    };
  }

  const pick = (values: Record<string, unknown>, fields: string[]) => Object.fromEntries(fields.map(field => [field, values[field]]));

  /** One group: the fields in `expected`, the phone's new values, a change made elsewhere first. */
  interface GroupCase {
    group: string;
    fields: string[];
    phone: (id: string) => Promise<Record<string, unknown>>;
    elsewhere: (id: string) => Promise<Record<string, unknown>>;
  }

  const GROUPS: GroupCase[] = [
    { group: 'money', fields: ['amountMinor', 'currency', 'accountId'], phone: async () => ({ amountMinor: 3000000 }), elsewhere: async () => ({ amountMinor: 2800000 }) },
    { group: 'kind', fields: ['type', 'semanticType'], phone: async () => ({ semanticType: 'own_transfer' }), elsewhere: async () => ({ semanticType: 'saving_deposit' }) },
    {
      group: 'category', fields: ['categoryId', 'needsReview', 'type'],
      phone: async () => ({ categoryId: await categoryIdOf('Продукты') }),
      elsewhere: async () => ({ categoryId: await categoryIdOf('Транспорт') }),
    },
    { group: 'note', fields: ['description'], phone: async () => ({ description: 'латте' }), elsewhere: async () => ({ description: 'капучино' }) },
    { group: 'merchant', fields: ['merchant'], phone: async () => ({ merchant: 'Starbucks' }), elsewhere: async () => ({ merchant: null }) },
    { group: 'day', fields: ['date'], phone: async () => ({ date: '2026-11-01' }), elsewhere: async () => ({ date: '2026-11-02' }) },
  ];

  /** The fields a conflict of the group names: its own, without the type the category only checks. */
  const conflictFields = (group: GroupCase) => group.fields.filter(field => !(group.group === 'category' && field === 'type'));

  describe.each(GROUPS)('the group «$group»', group => {
    it('written when the server still holds what the phone saw; conflicts []', async () => {
      const id = await record();
      const expected = pick(await seen(id), group.fields);
      const change = await group.phone(id);

      const res = await put(id, { ...change, expected });

      expect(res.status).toBe(200);
      expect(res.body.data.conflicts).toEqual([]);
      expect(await seen(id)).toMatchObject(change);
    });

    it('a repeat of the same edit changes nothing: no write, conflicts []', async () => {
      const id = await record();
      const expected = pick(await seen(id), group.fields);
      const change = await group.phone(id);
      await put(id, { ...change, expected });
      const after = await db.dataSource.query(`SELECT updatedAt, sync_seq FROM transactions WHERE id = ?`, [id]);

      const res = await put(id, { ...change, expected });

      expect([res.status, res.body.data.conflicts]).toEqual([200, []]);
      expect(await db.dataSource.query(`SELECT updatedAt, sync_seq FROM transactions WHERE id = ?`, [id])).toEqual(after);
    });

    it('changed elsewhere since: the whole group stays, and comes back in conflicts with the server’s values', async () => {
      const id = await record();
      const expected = pick(await seen(id), group.fields);
      expect((await put(id, await group.elsewhere(id))).status).toBe(200);
      const before = await seen(id);

      const res = await put(id, { ...(await group.phone(id)), expected });

      expect(res.status).toBe(200);
      expect(await seen(id)).toEqual(before);
      expect(res.body.data.conflicts).toEqual(conflictFields(group).map(field => ({ field, value: before[field] })));
    });
  });

  it('groups are independent: a conflict in the category does not stop the note', async () => {
    const id = await record();
    const saw = await seen(id);
    await put(id, { categoryId: await categoryIdOf('Транспорт') });

    const res = await put(id, {
      categoryId: await categoryIdOf('Продукты'), description: 'латте',
      expected: pick(saw, ['categoryId', 'needsReview', 'type', 'description']),
    });

    expect(res.body.data.conflicts.map((conflict: { field: string }) => conflict.field)).toEqual(['categoryId', 'needsReview']);
    expect(await seen(id)).toMatchObject({ categoryId: await categoryIdOf('Транспорт'), description: 'латте' });
  });

  it('the account became a dollar one in the Mini App: the amount from the phone is not written', async () => {
    const id = await record();
    const saw = await seen(id);
    const dollars = (await call('POST', '/accounts', { name: 'Доллары', kind: 'cash', currency: 'USD' })).body.data;
    expect((await put(id, { accountId: dollars.id, currency: 'USD', amountMinor: 1000 })).status).toBe(200);

    const res = await put(id, { amountMinor: 5000000, expected: pick(saw, ['amountMinor', 'currency', 'accountId']) });

    expect(res.body.data.conflicts).toEqual([
      { field: 'amountMinor', value: 1000 },
      { field: 'currency', value: 'USD' },
      { field: 'accountId', value: dollars.id },
    ]);
    expect(await seen(id)).toMatchObject({ amountMinor: 1000, currency: 'USD', accountId: dollars.id });
  });

  it('an expense made income on the phone, its category changed in the Mini App: the kind is not written, the Mini App’s category stays, both groups in conflicts', async () => {
    const id = await record();
    const saw = await seen(id);
    const groceries = await categoryIdOf('Продукты');
    await put(id, { categoryId: groceries });

    const res = await put(id, {
      type: 'income', semanticType: 'income',
      expected: pick(saw, ['type', 'semanticType', 'categoryId', 'needsReview']),
    });

    expect(await seen(id)).toMatchObject({ type: 'expense', semanticType: 'expense', categoryId: groceries });
    expect(res.body.data.conflicts).toEqual([
      { field: 'type', value: 'expense' },
      { field: 'semanticType', value: 'expense' },
      { field: 'categoryId', value: groceries },
      { field: 'needsReview', value: false },
    ]);
  });

  it('a change of type whose category still is what the phone saw: written, and the category moves as it does now', async () => {
    const id = await record({ category: 'Другое' });
    const saw = await seen(id);

    const res = await put(id, {
      type: 'income', semanticType: 'income',
      expected: pick(saw, ['type', 'semanticType', 'categoryId', 'needsReview']),
    });

    expect(res.body.data.conflicts).toEqual([]);
    expect(await seen(id)).toMatchObject({ type: 'income', semanticType: 'income', categoryId: await categoryIdOf('Другое', 'income') });
  });

  it('the same change of type sent again (the answer was lost) is a repeat, though the server moved the category', async () => {
    const id = await record({ category: 'Другое' });
    const body = { type: 'income', semanticType: 'income', expected: pick(await seen(id), ['type', 'semanticType', 'categoryId', 'needsReview']) };
    await put(id, body);
    const after = await seen(id);

    const res = await put(id, body);

    expect(res.body.data.conflicts).toEqual([]);
    expect(await seen(id)).toEqual(after);
  });

  it('a new type and a new category in one edit, the kind changed elsewhere: neither is written — a category belongs to its type', async () => {
    const id = await record();
    const saw = await seen(id);
    await put(id, { semanticType: 'own_transfer' });

    const res = await put(id, {
      type: 'income', semanticType: 'income', categoryId: await categoryIdOf('Зарплата', 'income'),
      expected: pick(saw, ['type', 'semanticType', 'categoryId', 'needsReview']),
    });

    expect(await seen(id)).toMatchObject({ type: 'expense', semanticType: 'own_transfer', categoryId: saw.categoryId });
    expect(res.body.data.conflicts.map((conflict: { field: string }) => conflict.field)).toEqual(['type', 'semanticType', 'categoryId', 'needsReview']);
  });

  it('without expected the answer is as before: no conflicts field, the edit written whatever changed', async () => {
    const id = await record();
    await put(id, { categoryId: await categoryIdOf('Транспорт') });

    const res = await put(id, { description: 'латте' });

    expect(res.status).toBe(200);
    expect(res.body.data).not.toHaveProperty('conflicts');
    expect(res.body.data).toMatchObject({ id, description: 'латте' });
  });

  describe('the category lesson (FT-184)', () => {
    async function phraseRecord(): Promise<string> {
      const other = await categoryIdOf('Другое');
      return record({
        category: 'Другое', description: 'капучино у дома', merchant: undefined, originalText: 'капучино у дома 25000',
        originalParsing: { amount: 25000, category: 'Другое', type: 'expense', categoryId: other },
      });
    }

    it('is taught when the category group is written', async () => {
      const id = await phraseRecord();
      const res = await put(id, { categoryId: await categoryIdOf('Кафе'), expected: pick(await seen(id), ['categoryId', 'needsReview', 'type']) });

      expect(res.body.data.conflicts).toEqual([]);
      expect(lessons.learnCategory).toHaveBeenCalledTimes(1);
    });

    it('is not taught when the category was changed elsewhere: the person chose for a record already changed', async () => {
      const id = await phraseRecord();
      const saw = await seen(id);
      await put(id, { categoryId: await categoryIdOf('Транспорт') });
      lessons.learnCategory.mockClear();
      lessons.unlearnRecord.mockClear();

      const res = await put(id, { categoryId: await categoryIdOf('Кафе'), expected: pick(saw, ['categoryId', 'needsReview', 'type']) });

      expect(res.body.data.conflicts).toHaveLength(2);
      expect(lessons.learnCategory).not.toHaveBeenCalled();
      expect(lessons.unlearnRecord).not.toHaveBeenCalled();
    });
  });

  it('a note or a merchant kept with spaces around it in the database is compared trimmed: no endless conflict (#491)', async () => {
    const id = await record();
    await db.dataSource.query(`UPDATE transactions SET description = '  кофе ', merchant = ' Bon  ' WHERE id = ?`, [id]);

    // The phone saw them as the server sends them, spaces and all
    const res = await put(id, {
      description: 'латте', merchant: 'Starbucks', expected: { description: '  кофе ', merchant: ' Bon  ' },
    });

    expect(res.body.data.conflicts).toEqual([]);
    expect(await seen(id)).toMatchObject({ description: 'латте', merchant: 'Starbucks' });
  });

  it('a conflict returns the note and the merchant as kept in the database, spaces and all (#495)', async () => {
    const id = await record();
    await db.dataSource.query(`UPDATE transactions SET description = '  кофе ', merchant = ' Bon  ' WHERE id = ?`, [id]);

    // The phone saw other values: both groups were changed elsewhere
    const res = await put(id, {
      description: 'латте', merchant: 'Starbucks', expected: { description: 'чай', merchant: 'Evos' },
    });

    expect(res.body.data.conflicts).toEqual([
      { field: 'description', value: '  кофе ' },
      { field: 'merchant', value: ' Bon  ' },
    ]);
  });

  /**
   * #491: an edit of the Mini App and one of the phone over the same record at once. Without a queue the phone's would
   * read the record before the Mini App's write lands and write its category over it, silently.
   */
  it('two PUTs of one record at once run one after another: the second sees what the first wrote (#491)', async () => {
    const id = await record();
    const saw = await seen(id);
    const repository = transactionModule.getRepository();
    const update = repository.update.bind(repository);
    jest.spyOn(repository, 'update').mockImplementation(async (...args) => {
      await new Promise(resolve => setTimeout(resolve, 50));
      return update(...args);
    });
    const transport = await categoryIdOf('Транспорт');
    const groceries = await categoryIdOf('Продукты');

    const [miniApp, phone] = await Promise.all([
      transactionModule.getUpdateTransactionUseCase().execute({ id, categoryId: transport }),
      transactionModule.getUpdateTransactionUseCase().executeChecked(
        { id, categoryId: groceries }, pick(saw, ['categoryId', 'needsReview', 'type'])
      ),
    ]);

    expect(miniApp.success && phone.success).toBe(true);
    expect(phone.success && phone.data.conflicts.map(conflict => conflict.field)).toEqual(['categoryId', 'needsReview']);
    expect((await seen(id)).categoryId).toBe(transport);
  });

  it('the learning PUT of the Mini App waits for the same record’s edit too (#491)', async () => {
    const id = await record();
    const saw = await seen(id);
    const repository = transactionModule.getRepository();
    const update = repository.update.bind(repository);
    jest.spyOn(repository, 'update').mockImplementation(async (...args) => {
      await new Promise(resolve => setTimeout(resolve, 50));
      return update(...args);
    });
    const transport = await categoryIdOf('Транспорт');

    const [, phone] = await Promise.all([
      transactionModule.getUpdateTransactionWithLearningUseCase().execute({ id, categoryId: transport }),
      transactionModule.getUpdateTransactionUseCase().executeChecked(
        { id, categoryId: await categoryIdOf('Продукты') }, pick(saw, ['categoryId', 'needsReview', 'type'])
      ),
    ]);

    expect(phone.success && phone.data.conflicts).toHaveLength(2);
    expect((await seen(id)).categoryId).toBe(transport);
  });

  describe('400, nothing written', () => {
    it.each(['__proto__', 'hasOwnProperty', 'constructor', 'toString'])(
      'a key of every object, %s, is not a field of an edit (#491)',
      async key => {
        const id = await record();
        const before = await seen(id);

        // Written by hand: an object literal would make `__proto__` the prototype, not a key
        const res = await put(id, JSON.parse(`{"description":"латте","expected":{"description":"кофе","${key}":"x"}}`));

        expect([res.status, res.body.error?.code]).toEqual([400, 'VALIDATION_ERROR']);
        expect(await seen(id)).toEqual(before);
      }
    );

    it.each([
      ['expected not an object', () => ({ description: 'латте', expected: 'x' })],
      ['a field expected does not know', () => ({ description: 'латте', expected: { description: 'кофе', colour: 'red' } })],
      ['a field of the changed group missing', () => ({ amountMinor: 3000000, expected: { amountMinor: 2500000, currency: 'UZS' } })],
      ['a new type without the category it checks', () => ({ type: 'income', semanticType: 'income', expected: { type: 'expense', semanticType: 'expense' } })],
      ['the old category by name', () => ({ category: 'Транспорт', expected: { categoryId: 'x', needsReview: false, type: 'expense' } })],
      ['a value of the wrong kind', () => ({ description: 'латте', expected: { description: 5 } })],
    ])('%s', async (_, body) => {
      const id = await record();
      const before = await seen(id);

      const res = await put(id, body());

      expect([res.status, res.body.error?.code]).toEqual([400, 'VALIDATION_ERROR']);
      expect(await seen(id)).toEqual(before);
    });
  });
});
