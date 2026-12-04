import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * #626: which operation of a bank statement became which record or move, so a statement is written once. A table of
 * its own, not a column of `transactions` or `account_moves`: neither is rebuilt (their change-number triggers, #480,
 * stay as they are), and a move made of two operations needs two rows. New and empty: no rows are touched.
 */
export class StatementImports1763000000000 implements MigrationInterface {
  name = 'StatementImports1763000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "statement_imports" ("user_id" varchar NOT NULL, "external_id" varchar NOT NULL, "kind" varchar NOT NULL, "target_id" varchar NOT NULL, "created_at" datetime NOT NULL DEFAULT (datetime('now')), PRIMARY KEY ("user_id", "external_id"))`);
    await queryRunner.query(`CREATE INDEX "IDX_statement_imports_target" ON "statement_imports" ("target_id") `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_statement_imports_target"`);
    await queryRunner.query(`DROP TABLE "statement_imports"`);
  }
}
