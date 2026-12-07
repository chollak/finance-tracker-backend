import type { DataSource } from 'typeorm';
import type { MetricsRecorder } from '../../domain/ports/Metrics';
import { todayDateOnly } from '../../domain/dates/dateOnly';

/** How often the counters in memory are added to `metrics_daily`. */
export const METRICS_FLUSH_MS = 60_000;

export interface MetricRow {
  day: string;
  name: string;
  value: number;
}

/**
 * The counters (#703): kept in memory by day (Tashkent) and name, added to `metrics_daily` every minute and on stop —
 * a restart loses at most a minute. Adding, not replacing: two processes in a row (a deploy) sum into the same day.
 */
export class DailyMetrics implements MetricsRecorder {
  private pending = new Map<string, MetricRow>();
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly dataSource: DataSource,
    private readonly now: () => Date = () => new Date()
  ) {}

  count(name: string, by = 1): void {
    if (!Number.isFinite(by) || by === 0) return;
    const day = todayDateOnly(this.now());
    const key = `${day}|${name}`;
    const row = this.pending.get(key);
    if (row) row.value += by;
    else this.pending.set(key, { day, name, value: by });
  }

  start(everyMs = METRICS_FLUSH_MS): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.flush().catch(() => undefined), everyMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.flush().catch(() => undefined);
  }

  /** Adds what is in memory to the table; a failed write keeps it for the next try. */
  async flush(): Promise<void> {
    if (this.pending.size === 0 || !this.dataSource.isInitialized) return;
    const rows = [...this.pending.values()];
    this.pending = new Map();
    try {
      await this.dataSource.transaction(async manager => {
        for (const row of rows) {
          await manager.query(
            `INSERT INTO "metrics_daily" ("day", "name", "value") VALUES (?, ?, ?)
             ON CONFLICT ("day", "name") DO UPDATE SET "value" = "value" + excluded."value"`,
            [row.day, row.name, Math.round(row.value)]
          );
        }
      });
    } catch (error) {
      for (const row of rows) this.count(row.name, row.value);
      throw error;
    }
  }

  /** Sets a counter of a past day to a value computed from the records (the digest's counts of records). */
  async set(day: string, name: string, value: number): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO "metrics_daily" ("day", "name", "value") VALUES (?, ?, ?)
       ON CONFLICT ("day", "name") DO UPDATE SET "value" = excluded."value"`,
      [day, name, Math.round(value)]
    );
  }

  /** The rows of the days from `fromDay` to `toDay`, both included, after a flush. */
  async read(fromDay: string, toDay: string): Promise<MetricRow[]> {
    await this.flush().catch(() => undefined);
    const rows: Array<{ day: string; name: string; value: number | string }> = await this.dataSource.query(
      `SELECT "day", "name", "value" FROM "metrics_daily" WHERE "day" >= ? AND "day" <= ? ORDER BY "day", "name"`,
      [fromDay, toDay]
    );
    return rows.map(row => ({ day: row.day, name: row.name, value: Number(row.value) }));
  }
}
