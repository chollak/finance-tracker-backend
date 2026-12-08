import { GetSoonPaymentsUseCase } from '../src/modules/transaction/application/getSoonPayments';
import { findRegularPayments, monthLater, regularLookbackStart, soonPayments } from '../src/modules/transaction/domain/regularPayments';
import { Transaction } from '../src/modules/transaction/domain/transactionEntity';
import { TransactionRepository } from '../src/modules/transaction/domain/transactionRepository';
import { createRegularPaymentsRoutes } from '../src/modules/transaction/presentation/controllers/regularPaymentsController';
import { UserModule } from '../src/modules/user/userModule';
import { SqliteUserRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserRepository';
import { prepareDatabaseOnce, TestDatabase } from './helpers/testDatabase';
import { startTestServer, TestServer } from './helpers/testServer';

function record(fields: Partial<Transaction> & Pick<Transaction, 'date' | 'amountMinor'>): Transaction {
  return {
    category: 'Связь', description: '', amount: fields.amountMinor! / 100, type: 'expense', semanticType: 'expense',
    userId: 'u1', currency: 'UZS', ...fields,
  } as Transaction;
}

/** A merchant paid on the same day of each month. */
function monthly(merchant: string, days: string[], amountMinor = 12_000_000, extra: Partial<Transaction> = {}): Transaction[] {
  return days.map((date) => record({ date, amountMinor, merchant, ...extra }));
}

const TODAY = '2026-12-07';

describe('Regular payments and «Скоро» (#789, the rule of iOS #719)', () => {
  it('finds a payment seen in three months at about the same amount, the next one a month after the last', () => {
    const found = findRegularPayments(
      [
        record({ date: '2026-09-10', amountMinor: 11_000_000, merchant: 'Uztelecom', categoryId: 'c1', categoryColor: 'sky' }),
        record({ date: '2026-10-10', amountMinor: 12_000_000, merchant: 'uztelecom ' }),
        record({ date: '2026-11-10', amountMinor: 12_500_000, merchant: 'Uztelecom', categoryId: 'c1', categoryColor: 'sky' }),
      ],
      TODAY
    );
    expect(found).toEqual([
      expect.objectContaining({
        name: 'Uztelecom', amountMinor: 12_000_000, currency: 'UZS', months: 3, lastDay: '2026-11-10', nextDay: '2026-12-10',
        categoryId: 'c1', categoryColor: 'sky',
      }),
    ]);
  });

  it('leaves out daily things, stopped payments, amounts all over the place, income and two months only', () => {
    const coffee = ['2026-09-01', '2026-09-02', '2026-09-03', '2026-10-01', '2026-10-02', '2026-10-03', '2026-11-01', '2026-11-02', '2026-11-03'];
    const records = [
      ...monthly('Кофе', coffee, 2_500_000),
      ...monthly('Старый', ['2026-07-05', '2026-08-05', '2026-09-05']),
      record({ date: '2026-09-15', amountMinor: 1_000_000, merchant: 'Разное' }),
      record({ date: '2026-10-15', amountMinor: 9_000_000, merchant: 'Разное' }),
      record({ date: '2026-11-15', amountMinor: 30_000_000, merchant: 'Разное' }),
      ...monthly('Зарплата', ['2026-09-05', '2026-10-05', '2026-11-05'], 900_000_000, { type: 'income', semanticType: 'income' }),
      ...monthly('Перевод', ['2026-09-05', '2026-10-05', '2026-11-05'], 900_000, { semanticType: 'own_transfer' }),
      ...monthly('Netflix', ['2026-10-20', '2026-11-20']),
    ];
    expect(findRegularPayments(records, TODAY)).toEqual([]);
  });

  it('groups by currency and falls back on the note without a merchant', () => {
    const found = findRegularPayments(
      [
        ...monthly('', ['2026-09-08', '2026-10-08', '2026-11-08'], 1_099, { currency: 'USD', description: 'iCloud' }),
        ...monthly('', ['2026-09-08', '2026-10-08', '2026-11-08'], 5_000_000, { description: 'iCloud' }),
      ],
      TODAY
    );
    expect(found.map((payment) => `${payment.name} ${payment.currency}`).sort()).toEqual(['iCloud USD', 'iCloud UZS']);
  });

  it('keeps the payments of today to seven days ahead, the nearest first', () => {
    const payments = findRegularPayments(
      [
        ...monthly('Аренда', ['2026-09-14', '2026-10-14', '2026-11-14']),
        ...monthly('Интернет', ['2026-09-07', '2026-10-07', '2026-11-07']),
        ...monthly('Кредит', ['2026-09-15', '2026-10-15', '2026-11-15']),
        ...monthly('Вчера', ['2026-09-06', '2026-10-06', '2026-11-06']),
      ],
      TODAY
    );
    expect(soonPayments(payments, TODAY).map((payment) => [payment.name, payment.daysAhead])).toEqual([
      ['Интернет', 0],
      ['Аренда', 7],
    ]);
  });

  it('moves the 31st to the end of a short month and across the year', () => {
    expect(monthLater('2026-01-31')).toBe('2026-02-28');
    expect(monthLater('2028-01-31')).toBe('2028-02-29');
    expect(monthLater('2026-12-15')).toBe('2027-01-15');
    expect(regularLookbackStart(TODAY)).toBe('2025-11-02');
  });

  describe('GET /api/regular-payments/soon', () => {
    let db: TestDatabase;
    let server: TestServer;
    let asked: Array<[string, string]>;
    const migrated = prepareDatabaseOnce();

    beforeEach(async () => {
      db = await migrated.open();
      const userModule = new UserModule(new SqliteUserRepository(db.dataSource));
      asked = [];
      const records = monthly('Uztelecom', ['2026-09-09', '2026-10-09', '2026-11-09']);
      const repository = {
        getByUserIdAndDateRange: async (_userId: string, from: string, to: string) => {
          asked.push([from, to]);
          return records;
        },
      } as unknown as TransactionRepository;
      const useCase = new GetSoonPaymentsUseCase(repository, () => new Date('2026-12-07T08:00:00Z'));
      server = await startTestServer({ '/regular-payments': createRegularPaymentsRoutes(useCase, userModule) });
    });

    afterEach(async () => {
      await server.close();
      await db.close();
    });

    it('gives a signed-in user the payments of the next days from ~400 days of records', async () => {
      const response = await server.request('GET', '/api/regular-payments/soon', { devUser: 777 });
      expect(response.status).toBe(200);
      expect(response.body.data.asOf).toBe(TODAY);
      expect(response.body.data.items).toEqual([expect.objectContaining({ name: 'Uztelecom', nextDay: '2026-12-09', daysAhead: 2, amountMinor: 12_000_000 })]);
      expect(asked).toEqual([['2025-11-02', TODAY]]);
    });

    it('is behind the general rate limit, as every route of the signed-in user (#831)', async () => {
      const res = await fetch(`${server.baseUrl}/api/regular-payments/soon`, { headers: { 'X-Dev-User-Id': '777' } });
      await res.arrayBuffer();
      expect(res.headers.get('ratelimit-limit')).toBe('600');
    });

    it('refuses an unknown user', async () => {
      expect((await server.request('GET', '/api/regular-payments/soon')).status).toBe(401);
    });
  });
});
