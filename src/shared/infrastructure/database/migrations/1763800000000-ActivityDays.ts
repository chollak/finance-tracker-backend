import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * #895: the days a person was in the app (Tashkent), one row per person and day — for the owner's dashboard: active
 * users and retention as counts, never who. A new table; filled back from the days records and transfers were written,
 * so the dashboard has a history from the start. No row of another table is touched.
 */
export class ActivityDays1763800000000 implements MigrationInterface {
  name = 'ActivityDays1763800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "activity_days" ("user_id" varchar NOT NULL, "day" varchar NOT NULL, PRIMARY KEY ("user_id", "day"))`);
    await queryRunner.query(`CREATE INDEX "IDX_activity_days_day" ON "activity_days" ("day") `);
    await queryRunner.query(
      `INSERT OR IGNORE INTO "activity_days" ("user_id", "day")
       SELECT DISTINCT "userId", date("createdAt", '+5 hours') FROM "transactions"
       WHERE "userId" IN (SELECT "id" FROM "users") AND "createdAt" IS NOT NULL`
    );
    await queryRunner.query(
      `INSERT OR IGNORE INTO "activity_days" ("user_id", "day")
       SELECT DISTINCT "user_id", date("created_at", '+5 hours') FROM "account_moves"
       WHERE "user_id" IN (SELECT "id" FROM "users") AND "created_at" IS NOT NULL`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_activity_days_day"`);
    await queryRunner.query(`DROP TABLE "activity_days"`);
  }
}
