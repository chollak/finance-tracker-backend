import type { DataSource, EntityManager } from 'typeorm';

/** The tail of the queue of transactions of each database. */
const queues = new WeakMap<DataSource, Promise<unknown>>();

/**
 * `dataSource.transaction`, one at a time. The app has one SQLite connection: a second BEGIN while a transaction is
 * open fails («cannot start a transaction within a transaction») and its rollback ends the first one too («cannot
 * commit - no transaction is active»). Every transaction of the app goes through here; a failed one does not stop the
 * next.
 */
export function serialTransaction<T>(dataSource: DataSource, work: (manager: EntityManager) => Promise<T>): Promise<T> {
  const previous = queues.get(dataSource) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => dataSource.transaction(work));
  queues.set(dataSource, next.catch(() => undefined));
  return next;
}
