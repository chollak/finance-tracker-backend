import type { DataSource } from 'typeorm';
import { Telegram } from 'telegraf';
import { parseTelegramIds } from '../../domain/access/telegramAccess';
import { registerMetrics } from '../../application/metrics';
import { createLogger, LogCategory, setErrorSink } from '../logging';
import { DailyDigest } from './dailyDigest';
import { DailyMetrics } from './dailyMetrics';
import { betterStackSender, MetricsShipping, SHIP_DAYS, SHIP_DAYS_ON_START, SHIP_EVERY_MS } from './metricsShipping';
import { ProductMetrics } from './productMetrics';

const logger = createLogger(LogCategory.SYSTEM);

export const METRICS_SINK = 'metrics';
/** How often the digest looks at the clock. */
const DIGEST_TICK_MS = 60_000;

export interface MetricsHandle {
  metrics: DailyMetrics;
  /** Stops the digest and writes what is in memory: before the database closes. */
  stop(): Promise<void>;
}

/**
 * The counters and the morning digest (#703), started by the composition root once the database is open. The counters
 * always run; every `error` line counts as `errors.total` and `errors.<category>`. The digest goes to
 * ADMIN_TELEGRAM_IDS through the Bot API (not the polling bot: it goes even while the bot retries), unless there are no
 * admins, no token or ADMIN_ALERTS=off.
 */
export function startMetrics(dataSource: DataSource, env: NodeJS.ProcessEnv = process.env): MetricsHandle {
  const metrics = new DailyMetrics(dataSource);
  registerMetrics(metrics);
  metrics.start();
  setErrorSink(METRICS_SINK, entry => {
    metrics.count('errors.total');
    metrics.count(`errors.${entry.category}`);
  });

  const admins = parseTelegramIds(env.ADMIN_TELEGRAM_IDS).ids;
  const token = env.TG_BOT_API_KEY?.trim();
  let timer: NodeJS.Timeout | undefined;
  if (admins.length > 0 && token && env.ADMIN_ALERTS !== 'off' && env.NODE_ENV !== 'test') {
    const telegram = new Telegram(token);
    const digest = new DailyDigest(metrics, dataSource, async text => {
      for (const chat of admins) await telegram.sendMessage(chat, text);
    });
    let running = false;
    timer = setInterval(() => {
      if (running) return;
      running = true;
      digest
        .tick()
        .catch(error => logger.warn('Morning digest not sent', { reason: error instanceof Error ? error.message : String(error) }))
        .finally(() => {
          running = false;
        });
    }, DIGEST_TICK_MS);
    timer.unref?.();
  }

  // The owner's dashboard (#895): the month once the app has settled after a start, then today and yesterday hourly
  const sender = betterStackSender(env);
  const shipTimers: NodeJS.Timeout[] = [];
  if (sender) {
    const shipping = new MetricsShipping(metrics, new ProductMetrics(metrics, dataSource), sender);
    const ship = (days: number) =>
      shipping
        .ship(days)
        .catch(error => logger.warn('Product metrics not shipped', { reason: error instanceof Error ? error.message : String(error) }));
    shipTimers.push(setTimeout(() => void ship(SHIP_DAYS_ON_START), 60_000), setInterval(() => void ship(SHIP_DAYS), SHIP_EVERY_MS));
    for (const shipTimer of shipTimers) shipTimer.unref?.();
  }

  return {
    metrics,
    stop: async () => {
      if (timer) clearInterval(timer);
      for (const shipTimer of shipTimers) clearTimeout(shipTimer);
      setErrorSink(METRICS_SINK, null);
      await metrics.stop();
      registerMetrics(null);
    },
  };
}
