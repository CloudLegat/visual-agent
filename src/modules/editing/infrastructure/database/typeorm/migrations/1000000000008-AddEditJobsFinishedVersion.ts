import type { MigrationInterface, QueryRunner } from 'typeorm'

export class AddEditJobsFinishedVersion1000000000008 implements MigrationInterface {
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "main"."edit_jobs" DROP COLUMN "finished_version"')
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "main"."edit_jobs" ADD COLUMN "finished_version" integer')
  }
}
