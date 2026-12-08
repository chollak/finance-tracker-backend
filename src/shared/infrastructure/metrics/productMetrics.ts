import type { DataSource } from 'typeorm';
import { addDaysToDateOnly } from '../../domain/dates/dateOnly';
import type { DailyMetrics } from './dailyMetrics';

/** The day boundary of Tashkent for the UTC timestamps of the tables. */
const LOCAL = `'+5 hours'`;
/** Days after sign-up when retention is measured. */
export const RETENTION_DAYS = [1, 7, 30] as const;

/**
 * The product's numbers of a day for the owner's dashboard (#895), computed from the tables and set into
 * `metrics_daily`: people (all, new, active over 1 / 7 / 30 days), retention as cohort and returned counts, records by
 * source and how many people wrote them, what phrases left out. Counts only: no amount, no text, no one named.
 */
export class ProductMetrics {
  constructor(
    private readonly metrics: DailyMetrics,
    private readonly dataSource: DataSource
  ) {}

  async compute(day: string): Promise<void> {
    const count = async (sql: string, parameters: unknown[]): Promise<number> => {
      const [row] = await this.dataSource.query<Array<{ n: number | string } | undefined>>(sql, parameters);
      return Number(row?.n ?? 0);
    };
    const set = (name: string, value: number) => this.metrics.set(day, name, value);

    await set('product.users.total', await count(`SELECT COUNT(*) AS "n" FROM "users" WHERE date("created_at", ${LOCAL}) <= ?`, [day]));
    await set('product.users.new', await count(`SELECT COUNT(*) AS "n" FROM "users" WHERE date("created_at", ${LOCAL}) = ?`, [day]));

    const active = (days: number) =>
      count(`SELECT COUNT(DISTINCT "user_id") AS "n" FROM "activity_days" WHERE "day" > ? AND "day" <= ?`, [addDaysToDateOnly(day, -days), day]);
    await set('product.active.day', await active(1));
    await set('product.active.week', await active(7));
    await set('product.active.month', await active(30));

    for (const after of RETENTION_DAYS) {
      const signedUp = addDaysToDateOnly(day, -after);
      await set(`product.retention.d${after}.cohort`, await count(`SELECT COUNT(*) AS "n" FROM "users" WHERE date("created_at", ${LOCAL}) = ?`, [signedUp]));
      await set(
        `product.retention.d${after}.returned`,
        await count(
          `SELECT COUNT(*) AS "n" FROM "users" u WHERE date(u."created_at", ${LOCAL}) = ?
           AND EXISTS (SELECT 1 FROM "activity_days" a WHERE a."user_id" = u."id" AND a."day" = ?)`,
          [signedUp, day]
        )
      );
    }

    const bySource: Array<{ source: string; n: number | string }> = await this.dataSource.query(
      `SELECT COALESCE("source", 'unknown') AS "source", COUNT(*) AS "n" FROM "transactions"
       WHERE date("createdAt", ${LOCAL}) = ? GROUP BY 1`,
      [day]
    );
    let total = 0;
    for (const row of bySource) {
      total += Number(row.n);
      await set(`records.${row.source}`, Number(row.n));
    }
    await set('records.total', total);
    await set('product.writers', await count(`SELECT COUNT(DISTINCT "userId") AS "n" FROM "transactions" WHERE date("createdAt", ${LOCAL}) = ?`, [day]));
    await set('capture.leftovers', await count(`SELECT COUNT(*) AS "n" FROM "capture_leftovers" WHERE date("created_at", ${LOCAL}) = ?`, [day]));
  }
}
