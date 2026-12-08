import { openMigratedDatabase, TestDatabase } from './helpers/testDatabase';
import { DailyMetrics } from '../src/shared/infrastructure/metrics/dailyMetrics';
import { DailyDigest, digestText } from '../src/shared/infrastructure/metrics/dailyDigest';
import { getMetrics, registerMetrics, timed } from '../src/shared/application/metrics';

/** #703: counters by day in `metrics_daily`, and the morning digest built from them — numbers only. */
describe('daily metrics', () => {
  let db: TestDatabase;
  beforeEach(async () => {
    db = await openMigratedDatabase();
  });
  afterEach(async () => {
    registerMetrics(null);
    await db.close();
  });

  it('adds counters by the Tashkent day and keeps adding after a flush', async () => {
    // 20:30 UTC is 01:30 of the next day in Tashkent
    const metrics = new DailyMetrics(db.dataSource, () => new Date('2026-12-05T20:30:00Z'));
    metrics.count('http.2xx');
    metrics.count('http.2xx', 2);
    await metrics.flush();
    metrics.count('http.2xx');

    expect(await metrics.read('2026-12-06', '2026-12-06')).toEqual([{ day: '2026-12-06', name: 'http.2xx', value: 4 }]);
  });

  it('timed counts calls, failures and time of the registered recorder', async () => {
    const metrics = new DailyMetrics(db.dataSource, () => new Date('2026-12-06T10:00:00Z'));
    registerMetrics(metrics);
    let clock = 0;
    const now = () => (clock += 500);

    await timed('openai.chat', async () => 'ok', now);
    await expect(timed('openai.chat', async () => { throw new Error('429'); }, now)).rejects.toThrow('429');

    const rows = await metrics.read('2026-12-06', '2026-12-06');
    expect(Object.fromEntries(rows.map(row => [row.name, row.value]))).toEqual({
      'openai.chat.calls': 2,
      'openai.chat.errors': 1,
      'openai.chat.ms': 1000,
    });
    expect(getMetrics()).toBe(metrics);
  });

  it('sends the digest once a day from 09:00 Tashkent, with yesterday’s records by source', async () => {
    await db.dataSource.query(`INSERT INTO "metrics_daily" ("day", "name", "value") VALUES ('2026-12-05', 'http.5xx', 3), ('2026-12-05', 'openai.chat.calls', 4), ('2026-12-05', 'openai.chat.ms', 6000)`);
    // Two records of yesterday in Tashkent (one written at 23:30 local = 18:30 UTC), one of today
    for (const [id, createdAt, source] of [
      ['a', '2026-12-05 04:00:00', 'telegram'],
      ['b', '2026-12-05 18:30:00', 'apple_pay'],
      ['c', '2026-12-05 19:30:00', 'telegram'],
    ]) {
      await db.dataSource.query(
        `INSERT INTO "transactions" ("id", "amount_minor", "type", "description", "date", "createdAt", "updatedAt", "userId", "category_id", "account_id", "source")
         VALUES (?, 100, 'expense', 'x', '2026-12-05', ?, ?, 'u1', 'other', 'acc', ?)`,
        [id, createdAt, createdAt, source]
      );
    }
    let now = new Date('2026-12-06T03:59:00Z'); // 08:59 Tashkent
    const metrics = new DailyMetrics(db.dataSource, () => now);
    const sent: string[] = [];
    const digest = new DailyDigest(metrics, db.dataSource, async text => void sent.push(text), () => now);

    expect(await digest.tick()).toBe('not_due');
    now = new Date('2026-12-06T04:00:00Z');
    expect(await digest.tick()).toBe('sent');
    expect(await digest.tick()).toBe('already_sent');

    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('сводка за 2026-12-05');
    expect(sent[0]).toContain('Записи: 2');
    expect(sent[0]).toContain('Люди: активны 0, за неделю 0, новых 0, всего 0');
    expect(sent[0]).toContain('apple_pay 1 · telegram 1');
    expect(sent[0]).toContain('5xx 3');
    expect(sent[0]).toContain('OpenAI разбор: 4, ошибок 0, в среднем 1,5 с');
  });

  it('marks a count more than twice the week’s average', () => {
    const rows = [
      { day: '2026-12-05', name: 'errors.total', value: 9 },
      { day: '2026-12-04', name: 'errors.total', value: 7 },
      { day: '2026-12-05', name: 'errors.DATABASE', value: 9 },
    ];
    const text = digestText('2026-12-05', rows);
    expect(text).toContain('Ошибки в журнале: 9 (за неделю в среднем 1) — больше обычного');
    expect(text).toContain('DATABASE 9');
  });
});
