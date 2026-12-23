import type { MigrationInterface, QueryRunner } from 'typeorm'

export class AddEditSessionsNotifyRoute1000000000007 implements MigrationInterface {
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "main"."edit_sessions" DROP COLUMN "notify_route"')
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "main"."edit_sessions"
      ADD COLUMN "notify_route" character varying(32),
      ADD CONSTRAINT "edit_sessions_notify_route_ck" CHECK ("notify_route" IN ('telegram', 'telegram-smoke'))
    `)
  }
}
