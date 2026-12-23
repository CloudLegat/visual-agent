import type { MigrationInterface, QueryRunner } from 'typeorm'

export class CreateTelegramDeliveriesTable1000000000009 implements MigrationInterface {
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE "main"."telegram_deliveries"')
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "main"."telegram_deliveries" (
        "event_id" character varying(64) NOT NULL,
        "job_id" uuid NOT NULL,
        "outcome" character varying(16) NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "telegram_deliveries_event_id_pk" PRIMARY KEY ("event_id"),
        CONSTRAINT "telegram_deliveries_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "main"."edit_jobs" ("id"),
        CONSTRAINT "telegram_deliveries_outcome_ck" CHECK ("outcome" IN ('sent', 'superseded', 'skipped'))
      )
    `)
    await queryRunner.query('GRANT SELECT, INSERT ON main.telegram_deliveries TO visual_app')
  }
}
