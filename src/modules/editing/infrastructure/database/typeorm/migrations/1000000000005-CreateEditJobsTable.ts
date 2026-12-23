import type { MigrationInterface, QueryRunner } from 'typeorm'

export class CreateEditJobsTable1000000000005 implements MigrationInterface {
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE "main"."edit_jobs"')
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "main"."edit_jobs" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "session_id" uuid NOT NULL,
        "owner_id" character varying(64) NOT NULL,
        "idempotency_key" character varying(128) NOT NULL,
        "operation" character varying(16) NOT NULL,
        "base_revision" integer NOT NULL,
        "base_version" integer NOT NULL,
        "selection_id" uuid,
        "dx" integer,
        "dy" integer,
        "status" character varying(16) NOT NULL DEFAULT 'queued',
        "attempts" integer NOT NULL DEFAULT 0,
        "available_at" timestamptz NOT NULL DEFAULT now(),
        "lease_expires_at" timestamptz,
        "result_revision" integer,
        "result_selection_id" uuid,
        "error_code" character varying(64),
        "error_message" text,
        "finished_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "edit_jobs_id_pk" PRIMARY KEY ("id"),
        CONSTRAINT "edit_jobs_owner_id_idempotency_key_uk" UNIQUE ("owner_id", "idempotency_key"),
        CONSTRAINT "edit_jobs_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "main"."edit_sessions" ("id"),
        CONSTRAINT "edit_jobs_base_revision_fk" FOREIGN KEY ("session_id", "base_revision") REFERENCES "main"."revisions" ("session_id", "number"),
        CONSTRAINT "edit_jobs_selection_id_fk" FOREIGN KEY ("selection_id") REFERENCES "main"."selections" ("id"),
        CONSTRAINT "edit_jobs_operation_ck" CHECK ("operation" IN ('segment', 'remove', 'move')),
        CONSTRAINT "edit_jobs_status_ck" CHECK ("status" IN ('queued', 'running', 'succeeded', 'stale', 'failed')),
        CONSTRAINT "edit_jobs_input_ck" CHECK (
          ("operation" = 'segment' AND "selection_id" IS NULL) OR ("operation" <> 'segment' AND "selection_id" IS NOT NULL)
        ),
        CONSTRAINT "edit_jobs_move_ck" CHECK (("operation" = 'move') = ("dx" IS NOT NULL AND "dy" IS NOT NULL))
      )
    `)
    await queryRunner.query(`
      CREATE UNIQUE INDEX "edit_jobs_active_session_uk" ON "main"."edit_jobs" ("session_id") WHERE "status" IN ('queued', 'running')
    `)
    await queryRunner.query(`
      CREATE INDEX "edit_jobs_recovery_indx" ON "main"."edit_jobs" ("status", "lease_expires_at", "available_at")
      WHERE "status" IN ('queued', 'running')
    `)
    await queryRunner.query('GRANT SELECT, INSERT, UPDATE ON main.edit_jobs TO visual_app')
  }
}
