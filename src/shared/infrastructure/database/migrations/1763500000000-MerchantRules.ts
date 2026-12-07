import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Roadmap №4: the user's rules «магазин → категория» — one row per merchant of the user, by `merchantKey`. A table of
 * its own, new and empty: no rows of other tables are touched.
 */
export class MerchantRules1763500000000 implements MigrationInterface {
  name = 'MerchantRules1763500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "merchant_rules" ("user_id" varchar NOT NULL, "merchant_key" varchar NOT NULL, "merchant" varchar NOT NULL, "category_id" varchar NOT NULL, "created_at" datetime NOT NULL DEFAULT (datetime('now')), "updated_at" datetime NOT NULL DEFAULT (datetime('now')), PRIMARY KEY ("user_id", "merchant_key"))`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "merchant_rules"`);
  }
}
