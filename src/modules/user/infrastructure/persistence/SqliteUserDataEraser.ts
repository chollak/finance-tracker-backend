import { DataSource } from 'typeorm';
import { AppDataSource } from '../../../../shared/infrastructure/database/database.config';
import { serialTransaction } from '../../../../shared/infrastructure/database/serialTransaction';
import { UserDataEraser } from '../../domain/userDataEraser';

/**
 * Every table that keeps a person's rows, with the columns that name them (#773). `tests/deleteMyData.test.ts` fails
 * when a migration adds a table with a user column that is not here. Order: rows that point at others go first; the
 * sync tombstones go last, after the deletes above wrote them through the sync triggers.
 */
export const USER_DATA_TABLES: ReadonlyArray<{ table: string; columns: readonly string[] }> = [
  { table: 'capture_leftovers', columns: ['user_id'] },
  { table: 'activity_days', columns: ['user_id'] },
  { table: 'account_moves', columns: ['user_id'] },
  { table: 'transactions', columns: ['userId'] },
  { table: 'savings_goals', columns: ['user_id'] },
  { table: 'accounts', columns: ['user_id'] },
  { table: 'merchant_rules', columns: ['user_id'] },
  { table: 'categories', columns: ['user_id'] },
  { table: 'goals', columns: ['user_id'] },
  { table: 'audits', columns: ['user_id'] },
  { table: 'statement_imports', columns: ['user_id'] },
  { table: 'budgets', columns: ['userId'] },
  { table: 'debts', columns: ['userId'] },
  { table: 'bot_messages', columns: ['user_id', 'chat_id'] },
  { table: 'handled_messages', columns: ['user_id', 'chat_id'] },
  { table: 'notifications_log', columns: ['user_id', 'chat_id'] },
  { table: 'login_tokens', columns: ['telegram_id'] },
  { table: 'app_signatures', columns: ['user_id'] },
  { table: 'subscriptions', columns: ['user_id'] },
  { table: 'usage_limits', columns: ['user_id'] },
  { table: 'user_settings', columns: ['user_id'] },
  { table: 'users', columns: ['id', 'telegram_id'] },
  { table: 'sync_tombstones', columns: ['user_id'] },
];

export class SqliteUserDataEraser implements UserDataEraser {
  constructor(private readonly dataSource: DataSource = AppDataSource) {}

  async eraseAll(ids: readonly string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const marks = ids.map(() => '?').join(', ');
    return serialTransaction(this.dataSource, async (manager) => {
      let deleted = 0;
      // A debt's payments name the debt, not the person
      const run = async (sql: string, parameters: string[]): Promise<void> => {
        await manager.query(sql, parameters);
        const [{ n }] = await manager.query<Array<{ n: number }>>('SELECT changes() AS n');
        deleted += Number(n);
      };
      await run(`DELETE FROM "debt_payments" WHERE "debtId" IN (SELECT "id" FROM "debts" WHERE "userId" IN (${marks}))`, [...ids]);
      for (const { table, columns } of USER_DATA_TABLES) {
        const where = columns.map((column) => `"${column}" IN (${marks})`).join(' OR ');
        await run(`DELETE FROM "${table}" WHERE ${where}`, columns.flatMap(() => [...ids]));
      }
      return deleted;
    });
  }
}
