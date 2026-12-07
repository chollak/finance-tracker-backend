import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * #763: the client's id for a transfer made from a phrase, unique per user, so a capture the offline queue repeats
 * returns the same transfer instead of a second one (as FT-106 for records). Older moves have none; SQLite lets any
 * number of NULLs share a unique index. A column added, not the table rebuilt: its sync triggers stay.
 */
export class AccountMoveClientId1763700000000 implements MigrationInterface {
  name = 'AccountMoveClientId1763700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "account_moves" ADD COLUMN "client_id" varchar`);
    await queryRunner.query(`CREATE UNIQUE INDEX "IDX_account_moves_user_client" ON "account_moves" ("user_id", "client_id") `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_account_moves_user_client"`);
    await queryRunner.query(`ALTER TABLE "account_moves" DROP COLUMN "client_id"`);
  }
}
