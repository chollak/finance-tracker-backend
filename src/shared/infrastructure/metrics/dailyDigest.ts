import type { DataSource } from 'typeorm';
import { addDaysToDateOnly, DEFAULT_TIME_ZONE, todayDateOnly } from '../../domain/dates/dateOnly';
import type { DailyMetrics, MetricRow } from './dailyMetrics';

/** The digest goes from this time on (Tashkent), once a day. */
export const DIGEST_TIME = '09:00';
const SENT = 'digest.sent';
const WEEK = 7;

function localTime(now: Date): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: DEFAULT_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
}

export type DigestOutcome = 'sent' | 'not_due' | 'already_sent';

/**
 * The morning digest to the admins (#703): yesterday's numbers against the week before — records by source, what
 * phrases left out, OpenAI calls, failures, time and tokens, HTTP answers by class, errors of the journal, alerts.
 * Numbers only. Once a day from DIGEST_TIME: the day's `digest.sent` row is written before sending, so a second tick,
 * a restart or a second process does not send it twice (a send that fails is not retried — the next one is tomorrow).
 */
export class DailyDigest {
  constructor(
    private readonly metrics: DailyMetrics,
    private readonly dataSource: DataSource,
    private readonly send: (text: string) => Promise<void>,
    private readonly now: () => Date = () => new Date()
  ) {}

  async tick(): Promise<DigestOutcome> {
    const now = this.now();
    if (localTime(now) < DIGEST_TIME) return 'not_due';
    const today = todayDateOnly(now);
    if ((await this.metrics.read(today, today)).some(row => row.name === SENT)) return 'already_sent';
    await this.metrics.set(today, SENT, 1);

    const yesterday = addDaysToDateOnly(today, -1);
    await this.countRecords(yesterday);
    const rows = await this.metrics.read(addDaysToDateOnly(yesterday, -WEEK), yesterday);
    await this.send(digestText(yesterday, rows));
    return 'sent';
  }

  /** Records written on the day by source, and the phrases that left something out — from the tables, as counts. */
  private async countRecords(day: string): Promise<void> {
    const bySource: Array<{ source: string; n: number | string }> = await this.dataSource.query(
      `SELECT COALESCE("source", 'unknown') AS "source", COUNT(*) AS "n" FROM "transactions"
       WHERE date("createdAt", '+5 hours') = ? GROUP BY 1`,
      [day]
    );
    let total = 0;
    for (const row of bySource) {
      total += Number(row.n);
      await this.metrics.set(day, `records.${row.source}`, Number(row.n));
    }
    await this.metrics.set(day, 'records.total', total);
    const [leftovers] = await this.dataSource.query<Array<{ n: number } | undefined>>(
      `SELECT COUNT(*) AS "n" FROM "capture_leftovers" WHERE date("created_at", '+5 hours') = ?`,
      [day]
    );
    await this.metrics.set(day, 'capture.leftovers', Number(leftovers?.n ?? 0));
  }
}

const number = (value: number): string => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 }).format(value);

/** The digest's text from the rows of the day and of the week before it. Exported for its test. */
export function digestText(day: string, rows: readonly MetricRow[]): string {
  const of = (name: string, onDay = day) => rows.find(row => row.day === onDay && row.name === name)?.value ?? 0;
  const weekAverage = (name: string) => {
    const before = rows.filter(row => row.day < day && row.name === name);
    return before.reduce((sum, row) => sum + row.value, 0) / WEEK;
  };
  /** A count with the week's average, and a mark when it is more than twice that. */
  const withWeek = (name: string) => {
    const value = of(name);
    const average = weekAverage(name);
    const mark = value > 0 && value > 2 * average ? ' — больше обычного' : '';
    return `${number(value)} (за неделю в среднем ${number(average)})${mark}`;
  };
  const prefixed = (prefix: string) =>
    rows
      .filter(row => row.day === day && row.name.startsWith(prefix) && row.name !== `${prefix}total` && row.value > 0)
      .map(row => `${row.name.slice(prefix.length)} ${number(row.value)}`)
      .join(' · ');

  const chatCalls = of('openai.chat.calls');
  const voiceCalls = of('openai.transcribe.calls');
  const lines = [
    `Kapelka: сводка за ${day}`,
    `Записи: ${withWeek('records.total')}`,
    prefixed('records.') ? `  ${prefixed('records.')}` : undefined,
    `Не записано из фраз: ${number(of('capture.leftovers'))}`,
    `OpenAI разбор: ${number(chatCalls)}, ошибок ${number(of('openai.chat.errors'))}` +
      (chatCalls ? `, в среднем ${number(of('openai.chat.ms') / chatCalls / 1000)} с, токенов ${number(of('openai.chat.tokens'))}` : ''),
    `Голос: ${number(voiceCalls)}, ошибок ${number(of('openai.transcribe.errors'))}` +
      (voiceCalls ? `, в среднем ${number(of('openai.transcribe.ms') / voiceCalls / 1000)} с` : ''),
    `HTTP: 2xx ${number(of('http.2xx'))} · 4xx ${number(of('http.4xx'))} · 5xx ${number(of('http.5xx'))}`,
    `Ошибки в журнале: ${withWeek('errors.total')}`,
    prefixed('errors.') ? `  ${prefixed('errors.')}` : undefined,
    `Тревог отправлено: ${number(of('alerts.sent'))}`,
  ];
  return lines.filter((line): line is string => line !== undefined).join('\n');
}
