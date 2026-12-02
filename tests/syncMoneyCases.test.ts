import 'reflect-metadata';
import fs from 'fs';
import path from 'path';
import { DataSource } from 'typeorm';
import { convertUsdToUzsMinor } from '../src/shared/domain/money/money';
import { createSyncReadDataSource } from '../src/shared/infrastructure/database/database.config';
import { AccountBook, summarizeAccounts } from '../src/modules/account/application/accountBook';
import { SqliteAccountRepository } from '../src/modules/account/infrastructure/SqliteAccountRepository';
import { SqliteTransactionRepository } from '../src/modules/transaction/infrastructure/persistence/SqliteTransactionRepository';
import { PeriodTotalsService } from '../src/modules/transaction/application/periodTotalsService';
import { GetSyncChangesUseCase, monthOf } from '../src/modules/sync/application/getSyncChanges';
import { SqliteSyncStore } from '../src/modules/sync/infrastructure/SqliteSyncStore';
import { DatabaseFile, prepareDatabaseOnce } from './helpers/testDatabase';

/**
 * #480: the money formulas by the shared examples of `tests/fixtures/sync/money-cases.json` (ios-offline-sync.md,
 * section 5). The iOS app checks its own code by the same file; the server's numbers come from where Home and the
 * checks of `GET /api/sync` take them: `balanceChanges` and `AccountBook`, `convertUsdToUzsMinor`, `summarizePeriod`.
 */

interface MoneyCase {
  name: string;
  today: string;
  usdRate: { rateMinor: number } | null;
  accounts: Array<{ id: string; name: string; kind: string; currency: string; openingBalanceMinor: number; openingDate: string; openingAt: string | null; isHidden: boolean }>;
  transactions: Array<{
    id: string; accountId: string; type: string; semanticType: string; amountMinor: number; currency: string; date: string;
    createdAt: string; needsReview: boolean; isArchived: boolean; deletedAt: string | null;
  }>;
  moves: Array<{
    id: string; kind: string; fromAccountId: string | null; toAccountId: string; fromAmountMinor: number | null; toAmountMinor: number;
    date: string; createdAt: string; deletedAt: string | null;
  }>;
  expected: {
    balances: Record<string, number>;
    totalMinor: number;
    missingRate: boolean;
    month: { from: string; to: string; incomeMinor: number; expenseMinor: number; needsReviewCount: number };
  };
}

const fixture: { conversions: Array<{ usdMinor: number; rateMinor: number; uzsMinor: number }>; cases: MoneyCase[] } = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'sync', 'money-cases.json'), 'utf8')
);

const USER = 'money-cases-user';
/** A moment as TypeORM writes a Date to SQLite: UTC, «YYYY-MM-DD HH:MM:SS.SSS». */
const stored = (iso: string | null) => (iso ? new Date(iso).toISOString().replace('T', ' ').replace('Z', '') : null);

async function write(ds: DataSource, money: MoneyCase): Promise<void> {
  for (const [index, a] of money.accounts.entries()) {
    await ds.query(
      `INSERT INTO accounts (id, user_id, name, kind, currency, opening_balance_minor, opening_date, opening_at, is_hidden, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [a.id, USER, a.name, a.kind, a.currency, a.openingBalanceMinor, a.openingDate, stored(a.openingAt), a.isHidden ? 1 : 0, index]
    );
  }
  for (const t of money.transactions) {
    await ds.query(
      `INSERT INTO transactions (id, amount_minor, type, semanticType, needsReview, description, date, createdAt, userId,
         isArchived, category_id, account_id, currency, deleted_at)
       VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, 'category', ?, ?, ?)`,
      [t.id, t.amountMinor, t.type, t.semanticType, t.needsReview ? 1 : 0, t.date, stored(t.createdAt), USER,
        t.isArchived ? 1 : 0, t.accountId, t.currency, stored(t.deletedAt)]
    );
  }
  for (const m of money.moves) {
    await ds.query(
      `INSERT INTO account_moves (id, user_id, kind, from_account_id, to_account_id, from_amount_minor, to_amount_minor, date, created_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [m.id, USER, m.kind, m.fromAccountId, m.toAccountId, m.fromAmountMinor, m.toAmountMinor, m.date, stored(m.createdAt), stored(m.deletedAt)]
    );
  }
  if (money.usdRate) {
    await ds.query(
      `INSERT INTO fx_rates (date, currency, rate_minor, source, fetched_at) VALUES (?, 'USD', ?, 'cbu', ?)`,
      [money.today, money.usdRate.rateMinor, stored(`${money.today}T03:00:00.000Z`)]
    );
  }
}

describe('the money formulas by the shared examples (#480)', () => {
  it.each(fixture.conversions)('$usdMinor cents at $rateMinor → $uzsMinor tiyin', ({ usdMinor, rateMinor, uzsMinor }) => {
    expect(convertUsdToUzsMinor(usdMinor, rateMinor)).toBe(uzsMinor);
  });

  describe.each(fixture.cases)('$name', money => {
    const migrated = prepareDatabaseOnce();
    let file: DatabaseFile;
    let app: DataSource;
    const read = { ds: undefined as DataSource | undefined };
    const rate = money.usdRate ? { rateMinor: money.usdRate.rateMinor, source: 'cbu' as const, date: money.today } : null;

    beforeEach(async () => {
      file = migrated.newFile();
      app = await file.open();
      await write(app, money);
    });

    afterEach(async () => {
      if (read.ds?.isInitialized) await read.ds.destroy();
      await file.remove();
    });

    it('balances and the total: balanceChanges and AccountBook', async () => {
      const repository = new SqliteAccountRepository(app);
      const book = new AccountBook(repository);
      book.setRateProvider({ effectiveUsdRate: async () => rate });

      const summary = await book.summary(USER);

      expect(Object.fromEntries(summary.accounts.map(account => [account.id, account.balanceMinor]))).toEqual(money.expected.balances);
      expect([summary.totalMinor, summary.missingRate]).toEqual([money.expected.totalMinor, money.expected.missingRate]);
      expect(summarizeAccounts(await repository.findByUserId(USER), await repository.balanceChanges(USER), rate)).toEqual(summary);
    });

    it('the month: summarizePeriod through the period totals service', async () => {
      const { from, to } = monthOf(money.today);
      const records = await new SqliteTransactionRepository(app).getByUserIdAndDateRange(USER, from, to);

      const totals = await new PeriodTotalsService({ effectiveUsdRate: async () => rate }).summarize(USER, records);

      expect({ from, to, incomeMinor: totals.incomeMinor, expenseMinor: totals.expenseMinor, needsReviewCount: totals.needsReview.count })
        .toEqual(money.expected.month);
    });

    it('the checks of GET /api/sync say the same', async () => {
      read.ds = createSyncReadDataSource(file.file);
      await read.ds.initialize();
      const useCase = new GetSyncChangesUseCase(new SqliteSyncStore(read.ds), async () => undefined, () => new Date(`${money.today}T12:00:00+05:00`));

      const answer = await useCase.execute({ userId: USER, query: {} });

      if (!answer.success) throw answer.error;
      expect(answer.data.checks).toEqual({
        cursor: answer.data.cursor,
        accounts: money.accounts.map(account => ({ id: account.id, balanceMinor: money.expected.balances[account.id] })),
        totalMinor: money.expected.totalMinor,
        month: money.expected.month,
      });
    });
  });
});
