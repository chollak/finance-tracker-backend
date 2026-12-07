import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * «План месяца» of iOS (roadmap №7, 2026-12): `user_settings.month_plan_minor`, null for every row that exists. An
 * added column, not a rebuild: the table has no sync triggers and keeps its rows as they are.
 */
export class MonthPlan1763400000000 implements MigrationInterface {
  name = 'MonthPlan1763400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "user_settings" ADD COLUMN "month_plan_minor" bigint`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "user_settings" DROP COLUMN "month_plan_minor"`);
  }
}
