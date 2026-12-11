import 'reflect-metadata';
import fs from 'fs';
import path from 'path';
import { DataSource } from 'typeorm';
import { SqliteTransactionRepository } from '../src/modules/transaction/infrastructure/persistence/SqliteTransactionRepository';
import { PeriodTotalsService } from '../src/modules/transaction/application/periodTotalsService';
import { GetMonthAnalyticsUseCase, MonthAnalytics } from '../src/modules/transaction/application/getMonthAnalytics';
import { GetCategoryAnalyticsUseCase } from '../src/modules/transaction/application/getCategoryAnalytics';
import { DatabaseFile, prepareDatabaseOnce } from './helpers/testDatabase';

/**
 * #656: analytics «куда уходят деньги» by the shared examples of `tests/fixtures/sync/analytics-cases.json`. The iOS
 * app counts its analytics from the copy on the phone and checks itself by the same file (`AnalyticsCasesTests`); the
 * server's numbers here come from the routes' own use cases over a real SQLite file.
 */

interface AnalyticsCase {
  name: string;
  today: string;
  usdRate: { rateMinor: number; source: 'cbu' | 'own' } | null;
  categories: Array<{ id: string; name: string; type: 'expense' | 'income'; color: string; isHidden: boolean }>;
  transactions: Array<{
    id: string; categoryId: string; type: string; semanticType: string; amountMinor: number; currency: string; date: string;
    createdAt: string; needsReview: boolean; isArchived: boolean; deletedAt: string | null;
  }>;
  queries: Array<{ month: string; type: 'expense' | 'income'; expected?: Expected }>;
}

type Expected = ReturnType<typeof shown> & { records: Record<string, string[]> };

const fixture: { cases: AnalyticsCase[] } = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'sync', 'analytics-cases.json'), 'utf8')
);

const USER = 'analytics-cases-user';
/** A moment as TypeORM writes a Date to SQLite: UTC, «YYYY-MM-DD HH:MM:SS.SSS». */
const stored = (iso: string | null) => (iso ? new Date(iso).toISOString().replace('T', ' ').replace('Z', '') : null);

/** What the phone shows of an answer: the frame's periods, the total, the rows, the insight and the dollars. */
function shown(answer: MonthAnalytics) {
  return {
    period: { from: answer.period.from, to: answer.period.to, wholeMonth: answer.period.wholeMonth },
    previous: answer.previous && { from: answer.previous.from, to: answer.previous.to, wholeMonth: answer.previous.wholeMonth },
    firstMonth: answer.firstMonth,
    firstDays: answer.firstDays,
    comparable: answer.comparable,
    totalMinor: answer.totalMinor,
    hasUsd: answer.hasUsd,
    previousTotalMinor: answer.previousTotalMinor,
    change: answer.change,
    categories: answer.categories.map(row => ({
      categoryId: row.categoryId, name: row.name, amountMinor: row.amountMinor, count: row.count, sharePercent: row.sharePercent,
      hasUsd: row.hasUsd, previousMinor: row.previousMinor, previousCount: row.previousCount, change: row.change,
    })),
    insight: answer.insight,
    usd: answer.usd,
  };
}

async function write(ds: DataSource, analytics: AnalyticsCase): Promise<void> {
  // Analytics reads no account: every record is on one card
  await ds.query(
    `INSERT INTO accounts (id, user_id, name, kind, currency, opening_balance_minor, opening_date, is_hidden, sort_order)
     VALUES ('card', ?, 'Карта', 'card', 'UZS', 0, '2026-01-01', 0, 0)`,
    [USER]
  );
  for (const [index, c] of analytics.categories.entries()) {
    await ds.query(
      `INSERT INTO categories (id, user_id, type, name, name_key, color, is_hidden, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [c.id, USER, c.type, c.name, c.name.toLowerCase(), c.color, c.isHidden ? 1 : 0, index]
    );
  }
  for (const t of analytics.transactions) {
    await ds.query(
      `INSERT INTO transactions (id, amount_minor, type, semanticType, needsReview, description, date, createdAt, userId,
         isArchived, category_id, account_id, currency, deleted_at)
       VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, 'card', ?, ?)`,
      [t.id, t.amountMinor, t.type, t.semanticType, t.needsReview ? 1 : 0, t.date, stored(t.createdAt), USER,
        t.isArchived ? 1 : 0, t.categoryId, t.currency, stored(t.deletedAt)]
    );
  }
}

describe('analytics by the shared examples (#656)', () => {
  const answers: unknown[][] = [];

  afterAll(() => {
    // `ANALYTICS_CASES_OUT=<file>` writes what the server answered: how a new case gets its `expected`
    const out = process.env.ANALYTICS_CASES_OUT;
    if (out) fs.writeFileSync(out, JSON.stringify(answers, null, 2));
  });

  describe.each(fixture.cases.map((analytics, index) => ({ ...analytics, index })))('$name', analytics => {
    const migrated = prepareDatabaseOnce();
    let file: DatabaseFile;
    let app: DataSource;
    const rates = { effectiveUsdRate: async () => analytics.usdRate };
    const now = () => new Date(`${analytics.today}T12:00:00+05:00`);

    beforeEach(async () => {
      file = migrated.newFile();
      app = await file.open();
      await write(app, analytics);
    });

    afterEach(async () => {
      await file.remove();
    });

    it.each(analytics.queries.map((query, index) => ({ ...query, index })))('$month $type', async query => {
      const repository = new SqliteTransactionRepository(app);
      const totals = new PeriodTotalsService(rates);
      const month = await new GetMonthAnalyticsUseCase(repository, totals, now).execute({
        userId: USER, query: { month: query.month, type: query.type },
      });
      if (!month.success) throw month.error;

      const categories = new GetCategoryAnalyticsUseCase(repository, totals, {
        findForUser: async (_user: string, id: string) => {
          const found = analytics.categories.find(category => category.id === id);
          return found ? ({ ...found, userId: USER } as never) : null;
        },
      }, now);
      const records: Record<string, string[]> = {};
      for (const row of month.data.categories) {
        const answer = await categories.execute({ userId: USER, categoryId: row.categoryId, query: { month: query.month, type: query.type } });
        if (!answer.success) throw answer.error;
        expect([answer.data.amountMinor, answer.data.count]).toEqual([row.amountMinor, row.count]);
        records[row.categoryId] = answer.data.records.map(record => record.id ?? "");
      }

      const actual = { ...shown(month.data), records };
      (answers[analytics.index] ??= [])[query.index] = actual;
      expect(query.expected).toBeDefined();
      expect(actual).toEqual(query.expected);
    });
  });
});
