import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * #440: what a phrase named and did not write — refused for what it says and named without an amount — kept by the
 * phrase's client id, so a repeat after a lost answer names them too. A table of its own, not a column of
 * `transactions`: a phrase may write no record at all, and `transactions` is not rebuilt (its change-number triggers,
 * #480, stay as they are). New and empty: no rows are touched.
 */
export class CaptureLeftovers1763100000000 implements MigrationInterface {
  name = 'CaptureLeftovers1763100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "capture_leftovers" ("user_id" varchar NOT NULL, "client_id" varchar NOT NULL, "not_written" text NOT NULL, "without_amount" text NOT NULL, "created_at" datetime NOT NULL DEFAULT (datetime('now')), PRIMARY KEY ("user_id", "client_id"))`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "capture_leftovers"`);
  }
}
