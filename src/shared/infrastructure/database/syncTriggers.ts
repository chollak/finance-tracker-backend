import { DataSource } from 'typeorm';

/**
 * The tables the iOS app keeps a copy of (#480, docs/knowledge-base/07-data-flow/ios-offline-sync.md, section 2): every
 * write to a row gives it the next change number `sync_seq` from the one counter of the database, and a row removed for
 * good leaves a tombstone. Triggers do it, not the repositories, so a write of raw SQL, a migration with data or a new
 * write path gets its number too.
 */
export interface SyncTable {
  table: 'transactions' | 'accounts' | 'account_moves' | 'categories';
  /** The column of the owner: `"userId"` in `transactions` (a table of before FT-099), `user_id` elsewhere. */
  ownerColumn: string;
  /** How a tombstone of this table names what was removed: the list of `GET /api/sync` it belongs to. */
  entity: 'transaction' | 'account' | 'move' | 'category';
}

export const SYNC_TABLES: readonly SyncTable[] = [
  { table: 'transactions', ownerColumn: '"userId"', entity: 'transaction' },
  { table: 'accounts', ownerColumn: '"user_id"', entity: 'account' },
  { table: 'account_moves', ownerColumn: '"user_id"', entity: 'move' },
  { table: 'categories', ownerColumn: '"user_id"', entity: 'category' },
];

const TRIGGER_KINDS = ['insert', 'update', 'delete'] as const;

export const syncTriggerNamesOf = (table: SyncTable['table']): string[] => TRIGGER_KINDS.map(kind => `${table}_sync_${kind}`);

/** The twelve triggers the start checks for: three on each of the four tables. */
export const SYNC_TRIGGER_NAMES: readonly string[] = SYNC_TABLES.flatMap(({ table }) => syncTriggerNamesOf(table));

const NEXT_NUMBER = `UPDATE "sync_counter" SET "seq" = "seq" + 1 WHERE "id" = 1;`;
const CURRENT_NUMBER = `(SELECT "seq" FROM "sync_counter" WHERE "id" = 1)`;

/**
 * The three triggers of a table, as SQL. A migration that rebuilds one of the four tables (`temporary_<table>` +
 * `DROP TABLE` + `RENAME`) loses them with the `DROP TABLE` and creates them again with these, in `up()` and in `down()`
 * (database-guide.md, «Пересборка таблицы снимает её триггеры»).
 *
 * The update trigger runs only when the write did not set `sync_seq` itself (`WHEN NEW.sync_seq IS OLD.sync_seq`): its
 * own `UPDATE` does, so it never fires on it, even with `recursive_triggers` on.
 */
export function syncTriggerStatements({ table, ownerColumn, entity }: SyncTable): string[] {
  const numberTheRow = `${NEXT_NUMBER}
  UPDATE "${table}" SET "sync_seq" = ${CURRENT_NUMBER} WHERE "id" = NEW."id";`;
  return [
    `CREATE TRIGGER "${table}_sync_insert" AFTER INSERT ON "${table}" BEGIN
  ${numberTheRow}
END`,
    `CREATE TRIGGER "${table}_sync_update" AFTER UPDATE ON "${table}" WHEN NEW."sync_seq" IS OLD."sync_seq" BEGIN
  ${numberTheRow}
END`,
    `CREATE TRIGGER "${table}_sync_delete" AFTER DELETE ON "${table}" BEGIN
  ${NEXT_NUMBER}
  INSERT INTO "sync_tombstones" ("seq", "user_id", "entity", "row_id", "deleted_at")
  VALUES (${CURRENT_NUMBER}, OLD.${ownerColumn}, '${entity}', OLD."id", datetime('now'));
END`,
  ];
}

export const dropSyncTriggerStatements = ({ table }: SyncTable): string[] =>
  syncTriggerNamesOf(table).map(name => `DROP TRIGGER IF EXISTS "${name}"`);

/** The names of the twelve triggers the database lacks, in the order of `SYNC_TRIGGER_NAMES`; empty when all are there. */
export async function findMissingSyncTriggers(dataSource: DataSource): Promise<string[]> {
  const rows: Array<{ name: string }> = await dataSource.query(`SELECT name FROM sqlite_master WHERE type = 'trigger'`);
  const present = new Set(rows.map(row => row.name));
  return SYNC_TRIGGER_NAMES.filter(name => !present.has(name));
}
