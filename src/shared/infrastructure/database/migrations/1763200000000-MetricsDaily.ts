import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * #703: the app's counters by day (Tashkent) — calls, failures, milliseconds, records by source. Numbers only. A table
 * of its own, new and empty: no rows of other tables are touched.
 */
export class MetricsDaily1763200000000 implements MigrationInterface {
  name = 'MetricsDaily1763200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "metrics_daily" ("day" varchar NOT NULL, "name" varchar NOT NULL, "value" integer NOT NULL DEFAULT (0), PRIMARY KEY ("day", "name"))`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "metrics_daily"`);
  }
}
