import { randomBytes } from 'crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';
import { dropSyncTriggerStatements, SYNC_TABLES, syncTriggerStatements } from '../syncTriggers';

/** The owner column of each table's index, as in the entities' `@Index`. */
const SYNC_INDEXES: Record<string, { name: string; owner: string }> = {
  transactions: { name: 'IDX_transactions_user_sync', owner: '"userId"' },
  accounts: { name: 'IDX_accounts_user_sync', owner: '"user_id"' },
  account_moves: { name: 'IDX_account_moves_user_sync', owner: '"user_id"' },
  categories: { name: 'IDX_categories_user_sync', owner: '"user_id"' },
};

/**
 * #480: change numbers for the iOS app's copy (docs/knowledge-base/07-data-flow/ios-offline-sync.md, section 2,
 * «Миграция»). In exactly this order:
 * 1. `sync_seq` on the four tables, and its indexes — adding a column with a default does not rewrite a table;
 * 2. the rows there are numbered across all four tables, so no two rows of the database share a number: a page cut on a
 *    number would otherwise lose the second row of it;
 * 3. `sync_counter` holds the last number given, `purged_seq` 0 and a new random `epoch`; `sync_tombstones` is created;
 * 4. then the twelve triggers — made earlier, they would fire on the numbering of step 2.
 *
 * No value of a user's row changes: each only gets its number.
 */
export class SyncSeq1762900000000 implements MigrationInterface {
  name = 'SyncSeq1762900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const { table } of SYNC_TABLES) {
      const index = SYNC_INDEXES[table];
      await queryRunner.query(`ALTER TABLE "${table}" ADD COLUMN "sync_seq" integer NOT NULL DEFAULT (0)`);
      await queryRunner.query(`CREATE INDEX "${index.name}" ON "${table}" (${index.owner}, "sync_seq") `);
    }

    let last = 0;
    for (const { table } of SYNC_TABLES) {
      await queryRunner.query(
        `UPDATE "${table}" SET "sync_seq" = numbered."n" + ?
         FROM (SELECT rowid AS "r", ROW_NUMBER() OVER (ORDER BY rowid) AS "n" FROM "${table}") AS numbered
         WHERE "${table}".rowid = numbered."r"`,
        [last]
      );
      const [{ count }] = (await queryRunner.query(`SELECT COUNT(*) AS "count" FROM "${table}"`)) as Array<{ count: number }>;
      last += Number(count);
    }

    await queryRunner.query(
      `CREATE TABLE "sync_counter" ("id" integer PRIMARY KEY CHECK ("id" = 1), "seq" integer NOT NULL, "purged_seq" integer NOT NULL DEFAULT (0), "epoch" text NOT NULL)`
    );
    await queryRunner.query(
      `INSERT INTO "sync_counter" ("id", "seq", "purged_seq", "epoch") VALUES (1, ?, 0, ?)`,
      [last, randomBytes(16).toString('hex')]
    );
    await queryRunner.query(
      `CREATE TABLE "sync_tombstones" ("seq" integer PRIMARY KEY NOT NULL, "user_id" varchar NOT NULL, "entity" varchar NOT NULL, "row_id" varchar NOT NULL, "deleted_at" datetime NOT NULL)`
    );
    await queryRunner.query(`CREATE INDEX "IDX_sync_tombstones_user_seq" ON "sync_tombstones" ("user_id", "seq") `);

    for (const table of SYNC_TABLES) {
      for (const statement of syncTriggerStatements(table)) await queryRunner.query(statement);
    }
  }

  /**
   * Takes everything away again, its triggers too: the build before this one neither numbers nor checks them. A column
   * named in a trigger or an index cannot be dropped, so they go first.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of SYNC_TABLES) {
      for (const statement of dropSyncTriggerStatements(table)) await queryRunner.query(statement);
    }
    await queryRunner.query(`DROP INDEX "IDX_sync_tombstones_user_seq"`);
    await queryRunner.query(`DROP TABLE "sync_tombstones"`);
    await queryRunner.query(`DROP TABLE "sync_counter"`);
    for (const { table } of [...SYNC_TABLES].reverse()) {
      await queryRunner.query(`DROP INDEX "${SYNC_INDEXES[table].name}"`);
      await queryRunner.query(`ALTER TABLE "${table}" DROP COLUMN "sync_seq"`);
    }
  }
}
