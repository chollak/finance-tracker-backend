import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * #450: when the iOS app's signature expires, as its token's owner last sent it (`X-App-Signature-Expires`), for the
 * bot to remind the day before. A table of its own, not a column of `user_settings`: it is what the phone reports, not
 * a setting, and `GET /api/settings` stays as it is. New and empty: no rows are touched.
 */
export class AppSignatures1762800000000 implements MigrationInterface {
  name = 'AppSignatures1762800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "app_signatures" ("user_id" varchar PRIMARY KEY NOT NULL, "expires_at" datetime NOT NULL, "updated_at" datetime NOT NULL DEFAULT (datetime('now')))`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "app_signatures"`);
  }
}
