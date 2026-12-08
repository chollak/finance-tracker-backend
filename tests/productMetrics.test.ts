import { openMigratedDatabase, TestDatabase } from './helpers/testDatabase';
import { DailyMetrics } from '../src/shared/infrastructure/metrics/dailyMetrics';
import { ProductMetrics } from '../src/shared/infrastructure/metrics/productMetrics';
import { betterStackSender, MetricsShipping, ShippedMetric, shippedName, toShipped } from '../src/shared/infrastructure/metrics/metricsShipping';
import { GetOrCreateUserUseCase } from '../src/modules/user/application/getOrCreateUserUseCase';
import { registerMetrics } from '../src/shared/application/metrics';
import type { UserRepository } from '../src/modules/user/domain/userRepository';

/** #895: the owner's dashboard — product numbers by day, counts only, shipped to Better Stack as gauges. */
describe('product metrics', () => {
  let db: TestDatabase;
  beforeEach(async () => {
    db = await openMigratedDatabase();
  });
  afterEach(async () => {
    registerMetrics(null);
    await db.close();
  });

  const addUser = (id: string, createdAt: string) =>
    db.dataSource.query(`INSERT INTO "users" ("id", "telegram_id", "created_at", "updated_at") VALUES (?, ?, ?, ?)`, [id, id, createdAt, createdAt]);
  const addActivity = (id: string, day: string) => db.dataSource.query(`INSERT INTO "activity_days" ("user_id", "day") VALUES (?, ?)`, [id, day]);
  const valuesOf = async (metrics: DailyMetrics, day: string) =>
    Object.fromEntries((await metrics.read(day, day)).map(row => [row.name, row.value]));

  it('marks a person active once a day, by the Tashkent day', async () => {
    let now = new Date('2026-12-07T10:00:00Z');
    const metrics = new DailyMetrics(db.dataSource, () => now);
    metrics.seen('u1');
    metrics.seen('u1');
    await metrics.flush();
    metrics.seen('u1');
    now = new Date('2026-12-07T19:30:00Z'); // 00:30 of the 8th in Tashkent
    metrics.seen('u1');
    await metrics.flush();

    expect(await db.dataSource.query(`SELECT "user_id", "day" FROM "activity_days" ORDER BY "day"`)).toEqual([
      { user_id: 'u1', day: '2026-12-07' },
      { user_id: 'u1', day: '2026-12-08' },
    ]);
  });

  it('a user lookup marks the day of that user', async () => {
    const metrics = new DailyMetrics(db.dataSource, () => new Date('2026-12-07T10:00:00Z'));
    registerMetrics(metrics);
    const repository = { getOrCreate: async () => ({ id: 'u7' }) } as unknown as UserRepository;
    await new GetOrCreateUserUseCase(repository).execute({ telegramId: '7' });
    await metrics.flush();
    expect(await db.dataSource.query(`SELECT "user_id" FROM "activity_days"`)).toEqual([{ user_id: 'u7' }]);
  });

  it('counts people, activity, retention and writers of a day', async () => {
    await addUser('old', '2026-11-07 05:00:00'); // 30 days before the 7th
    await addUser('week', '2026-11-30 05:00:00'); // 7 days before
    await addUser('yday', '2026-12-05 20:00:00'); // 01:00 of the 6th in Tashkent
    await addUser('new', '2026-12-07 05:00:00');
    await addActivity('old', '2026-12-07');
    await addActivity('yday', '2026-12-07');
    await addActivity('week', '2026-12-02');
    await addActivity('new', '2026-12-07');
    await db.dataSource.query(
      `INSERT INTO "transactions" ("id", "amount_minor", "type", "description", "date", "createdAt", "updatedAt", "userId", "category_id", "account_id", "source")
       VALUES ('t1', 100, 'expense', 'x', '2026-12-07', '2026-12-07 05:00:00', '2026-12-07 05:00:00', 'old', 'other', 'acc', 'telegram'),
              ('t2', 100, 'expense', 'x', '2026-12-07', '2026-12-07 06:00:00', '2026-12-07 06:00:00', 'old', 'other', 'acc', 'ios')`
    );
    const metrics = new DailyMetrics(db.dataSource);
    await new ProductMetrics(metrics, db.dataSource).compute('2026-12-07');

    expect(await valuesOf(metrics, '2026-12-07')).toEqual({
      'product.users.total': 4,
      'product.users.new': 1,
      'product.active.day': 3,
      'product.active.week': 4,
      'product.active.month': 4,
      'product.retention.d1.cohort': 1,
      'product.retention.d1.returned': 1,
      'product.retention.d7.cohort': 1,
      'product.retention.d7.returned': 0,
      'product.retention.d30.cohort': 1,
      'product.retention.d30.returned': 1,
      'product.writers': 1,
      'records.telegram': 1,
      'records.ios': 1,
      'records.total': 2,
      'capture.leftovers': 0,
    });
  });

  it('ships every number of the last days as a gauge at noon of its day', async () => {
    await addUser('u1', '2026-12-06 05:00:00');
    await db.dataSource.query(`INSERT INTO "metrics_daily" ("day", "name", "value") VALUES ('2026-12-06', 'http.5xx', 2), ('2026-12-06', 'digest.sent', 1), ('2026-12-05', 'http.5xx', 9)`);
    const metrics = new DailyMetrics(db.dataSource, () => new Date('2026-12-07T10:00:00Z'));
    metrics.seen('u1');
    const sent: ShippedMetric[][] = [];
    const shipping = new MetricsShipping(metrics, new ProductMetrics(metrics, db.dataSource), async batch => void sent.push(batch), () => new Date('2026-12-07T10:00:00Z'));

    const count = await shipping.ship(2);

    const names = sent[0].map(metric => `${metric.dt.slice(0, 10)} ${metric.name}`);
    expect(count).toBe(sent[0].length);
    expect(names).toContain('2026-12-06 kapelka_http_5xx');
    expect(names).not.toContain('2026-12-05 kapelka_http_5xx');
    expect(names.some(name => name.includes('digest'))).toBe(false);
    expect(sent[0]).toContainEqual({ name: 'kapelka_product_active_day', gauge: { value: 1 }, dt: '2026-12-07T12:00:00+05:00' });
    expect(sent[0]).toContainEqual({ name: 'kapelka_product_retention_d1_returned', gauge: { value: 1 }, dt: '2026-12-07T12:00:00+05:00' });
  });

  it('names and payload', () => {
    expect(shippedName('openai.chat.calls')).toBe('kapelka_openai_chat_calls');
    expect(toShipped([{ day: '2026-12-01', name: 'records.total', value: 3 }])).toEqual([
      { name: 'kapelka_records_total', gauge: { value: 3 }, dt: '2026-12-01T12:00:00+05:00' },
    ]);
  });

  it('sends to the journal source’s ingesting host, and not at all without a token or under Jest', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const post = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return { ok: true, status: 202 } as Response;
    }) as unknown as typeof fetch;
    const send = betterStackSender({ LOGS_SOURCE_TOKEN: 'tok', LOGS_INGEST_HOST: 'in.example' }, post);
    await send!([{ name: 'kapelka_x', gauge: { value: 1 }, dt: '2026-12-01T12:00:00+05:00' }]);

    expect(calls[0].url).toBe('https://in.example/metrics');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(JSON.parse(String(calls[0].init.body))).toEqual([{ name: 'kapelka_x', gauge: { value: 1 }, dt: '2026-12-01T12:00:00+05:00' }]);
    expect(betterStackSender({ LOGS_INGEST_HOST: 'in.example' }, post)).toBeNull();
    expect(betterStackSender({ LOGS_SOURCE_TOKEN: 'tok', LOGS_INGEST_HOST: 'in.example', NODE_ENV: 'test' }, post)).toBeNull();
  });
});
