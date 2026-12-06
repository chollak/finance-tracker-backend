import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Subcategories («Семья → Жена», iOS «Новая категория»): `categories.parent_id`, null for every row that exists. An
 * added column, not a rebuild: the table keeps its sync triggers and its rows as they are.
 */
export class CategoryParent1763300000000 implements MigrationInterface {
  name = 'CategoryParent1763300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "categories" ADD COLUMN "parent_id" varchar`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "categories" DROP COLUMN "parent_id"`);
  }
}
