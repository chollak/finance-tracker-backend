import { openMigratedDatabase, TestDatabase } from './helpers/testDatabase';
import { DailyMetrics } from '../src/shared/infrastructure/metrics/dailyMetrics';
import { serialTransaction } from '../src/shared/infrastructure/database/serialTransaction';

/**
 * The app has one SQLite connection: two transactions at once break each other («cannot start a transaction within a
 * transaction», then «cannot commit - no transaction is active»). The metrics flush every minute met the digest's flush
 * at the same second and wrote these errors in a loop (2026-12-08).
 */
describe('serial transactions on the one SQLite connection', () => {
  let db: TestDatabase;
  beforeEach(async () => {
    db = await openMigratedDatabase();
  });
  afterEach(async () => {
    await db.close();
  });

  it('two flushes of the counters at once both write, without a database error', async () => {
    const metrics = new DailyMetrics(db.dataSource, () => new Date('2026-12-08T12:00:00Z'));
    metrics.seen('u1');
    metrics.count('http.2xx', 3);
    const first = metrics.flush();
    metrics.count('errors.total');
    await expect(Promise.all([first, metrics.flush()])).resolves.toBeDefined();

    const rows = await metrics.read('2026-12-08', '2026-12-08');
    expect(Object.fromEntries(rows.map(row => [row.name, row.value]))).toEqual({ 'errors.total': 1, 'http.2xx': 3 });
    expect(await db.dataSource.query(`SELECT "user_id" FROM "activity_days"`)).toEqual([{ user_id: 'u1' }]);
  });

  it('runs transactions one after another, a failed one does not stop the next', async () => {
    const order: string[] = [];
    const slow = serialTransaction(db.dataSource, async manager => {
      order.push('a:start');
      await manager.query(`SELECT 1`);
      await new Promise(resolve => setTimeout(resolve, 20));
      order.push('a:end');
    });
    const failing = serialTransaction(db.dataSource, async () => {
      order.push('b');
      throw new Error('boom');
    });
    const last = serialTransaction(db.dataSource, async manager => {
      order.push('c');
      return manager.query(`SELECT 2 AS n`);
    });

    await expect(slow).resolves.toBeUndefined();
    await expect(failing).rejects.toThrow('boom');
    await expect(last).resolves.toEqual([{ n: 2 }]);
    expect(order).toEqual(['a:start', 'a:end', 'b', 'c']);
  });
});
