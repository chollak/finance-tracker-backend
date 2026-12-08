import { addDaysToDateOnly, todayDateOnly } from '../../domain/dates/dateOnly';
import type { DailyMetrics, MetricRow } from './dailyMetrics';
import type { ProductMetrics } from './productMetrics';

/** How often today's and yesterday's numbers go out; the first send after a start covers the dashboard's month. */
export const SHIP_EVERY_MS = 60 * 60_000;
export const SHIP_DAYS_ON_START = 30;
export const SHIP_DAYS = 2;
/** Rows that are bookkeeping, not numbers to chart. */
const NOT_SHIPPED = new Set(['digest.sent']);

export interface ShippedMetric {
  name: string;
  gauge: { value: number };
  /** Noon of the day in Tashkent: one point per day; the dashboard takes the latest of the day. */
  dt: string;
}

/** `product.active.day` → `kapelka_product_active_day`. */
export function shippedName(name: string): string {
  return `kapelka_${name.replace(/[^A-Za-z0-9]+/g, '_')}`;
}

export function toShipped(rows: readonly MetricRow[]): ShippedMetric[] {
  return rows
    .filter(row => !NOT_SHIPPED.has(row.name))
    .map(row => ({ name: shippedName(row.name), gauge: { value: row.value }, dt: `${row.day}T12:00:00+05:00` }));
}

export type MetricsSender = (metrics: ShippedMetric[]) => Promise<void>;

/**
 * Sends to Better Stack Metrics (#895) through the journal's source (LOGS_SOURCE_TOKEN, LOGS_INGEST_HOST): its metrics
 * stay 30 days, the logs only 3. Null without a token, and under Jest.
 */
export function betterStackSender(env: NodeJS.ProcessEnv = process.env, post: typeof fetch = fetch): MetricsSender | null {
  const token = env.LOGS_SOURCE_TOKEN?.trim();
  const host = env.LOGS_INGEST_HOST?.trim();
  if (!token || !host || env.NODE_ENV === 'test') return null;
  const url = `${host.startsWith('http') ? host : `https://${host}`}/metrics`;
  return async metrics => {
    if (metrics.length === 0) return;
    const response = await post(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(metrics),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Better Stack metrics answered ${response.status}`);
  };
}

/**
 * The owner's dashboard feed (#895): computes the product numbers of the last days and sends every row of those days —
 * the product's and the counters' — as gauges. Numbers only, as `metrics_daily` keeps them.
 */
export class MetricsShipping {
  constructor(
    private readonly metrics: DailyMetrics,
    private readonly product: ProductMetrics,
    private readonly send: MetricsSender,
    private readonly now: () => Date = () => new Date()
  ) {}

  /** Returns how many numbers went out. */
  async ship(days: number): Promise<number> {
    await this.metrics.flush();
    const today = todayDateOnly(this.now());
    const from = addDaysToDateOnly(today, -(days - 1));
    for (let day = from; day <= today; day = addDaysToDateOnly(day, 1)) await this.product.compute(day);
    const shipped = toShipped(await this.metrics.read(from, today));
    await this.send(shipped);
    return shipped.length;
  }
}
