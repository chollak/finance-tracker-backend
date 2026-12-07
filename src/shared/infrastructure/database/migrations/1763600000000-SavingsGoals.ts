import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Roadmap №10: «Цели» — how much to save and by when, saved on an account of its own or put aside by hand. A table of
 * its own, new and empty: no rows of other tables are touched.
 */
export class SavingsGoals1763600000000 implements MigrationInterface {
  name = 'SavingsGoals1763600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "savings_goals" ("id" varchar PRIMARY KEY NOT NULL, "user_id" varchar NOT NULL, "name" varchar NOT NULL, "target_minor" bigint NOT NULL, "currency" varchar NOT NULL, "account_id" varchar, "saved_minor" bigint NOT NULL DEFAULT (0), "due_on" date, "sort_order" integer NOT NULL DEFAULT (0), "created_at" datetime NOT NULL DEFAULT (datetime('now')), "updated_at" datetime NOT NULL DEFAULT (datetime('now')))`);
    await queryRunner.query(`CREATE INDEX "IDX_savings_goals_user" ON "savings_goals" ("user_id") `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_savings_goals_user"`);
    await queryRunner.query(`DROP TABLE "savings_goals"`);
  }
}
