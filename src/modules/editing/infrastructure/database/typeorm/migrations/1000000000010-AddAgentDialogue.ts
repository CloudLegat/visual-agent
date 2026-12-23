import type { MigrationInterface, QueryRunner } from 'typeorm'

export class AddAgentDialogue1000000000010 implements MigrationInterface {
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE "main"."session_locks"')
    await queryRunner.query('DROP INDEX "main"."edit_sessions_owner_created_indx"')
    await queryRunner.query('ALTER TABLE "main"."edit_sessions" DROP COLUMN "pending_clarification", DROP COLUMN "focus_target"')
    await queryRunner.query(`
      ALTER TABLE "main"."edit_jobs"
      DROP CONSTRAINT "edit_jobs_agent_ck", DROP CONSTRAINT "edit_jobs_outcome_ck",
      DROP COLUMN "instruction", DROP COLUMN "follow_up", DROP COLUMN "outcome", DROP COLUMN "reply", DROP COLUMN "turn", DROP COLUMN "lock_labels",
      DROP CONSTRAINT "edit_jobs_input_ck", DROP CONSTRAINT "edit_jobs_operation_ck",
      ADD CONSTRAINT "edit_jobs_operation_ck" CHECK ("operation" IN ('segment', 'remove', 'move')),
      ADD CONSTRAINT "edit_jobs_input_ck" CHECK (
        ("operation" = 'segment' AND "selection_id" IS NULL) OR ("operation" <> 'segment' AND "selection_id" IS NOT NULL)
      )
    `)
    await queryRunner.query(`
      ALTER TABLE "main"."revisions" DROP CONSTRAINT "revisions_operation_ck",
      ADD CONSTRAINT "revisions_operation_ck" CHECK ("operation" IN ('upload', 'remove', 'move'))
    `)
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "main"."revisions" DROP CONSTRAINT "revisions_operation_ck",
      ADD CONSTRAINT "revisions_operation_ck" CHECK ("operation" IN ('upload', 'remove', 'move', 'agent'))
    `)
    await queryRunner.query(`
      ALTER TABLE "main"."edit_jobs"
      DROP CONSTRAINT "edit_jobs_operation_ck", DROP CONSTRAINT "edit_jobs_input_ck",
      ADD CONSTRAINT "edit_jobs_operation_ck" CHECK ("operation" IN ('segment', 'remove', 'move', 'agent')),
      ADD CONSTRAINT "edit_jobs_input_ck" CHECK (
        ("operation" IN ('segment', 'agent') AND "selection_id" IS NULL) OR ("operation" IN ('remove', 'move') AND "selection_id" IS NOT NULL)
      ),
      ADD COLUMN "instruction" character varying(1600),
      ADD COLUMN "follow_up" jsonb,
      ADD COLUMN "outcome" character varying(16),
      ADD COLUMN "reply" text,
      ADD COLUMN "turn" jsonb,
      ADD COLUMN "lock_labels" character varying(180)[],
      ADD CONSTRAINT "edit_jobs_agent_ck" CHECK (("operation" = 'agent') = ("instruction" IS NOT NULL)),
      ADD CONSTRAINT "edit_jobs_outcome_ck" CHECK ("outcome" IN ('answered', 'applied', 'clarify', 'refused', 'undone', 'unlocked'))
    `)
    await queryRunner.query(`
      ALTER TABLE "main"."edit_sessions"
      ADD COLUMN "pending_clarification" jsonb,
      ADD COLUMN "focus_target" character varying(180)
    `)
    await queryRunner.query('CREATE INDEX "edit_sessions_owner_created_indx" ON "main"."edit_sessions" ("owner_id", "created_at" DESC)')
    await queryRunner.query(`
      CREATE TABLE "main"."session_locks" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "session_id" uuid NOT NULL,
        "owner_id" character varying(64) NOT NULL,
        "label" character varying(180) NOT NULL,
        "mask_asset_id" uuid NOT NULL,
        "anchor_revision" integer NOT NULL,
        "created_job_id" uuid NOT NULL,
        "released_job_id" uuid,
        "released_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "session_locks_id_pk" PRIMARY KEY ("id"),
        CONSTRAINT "session_locks_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "main"."edit_sessions" ("id"),
        CONSTRAINT "session_locks_mask_asset_id_fk" FOREIGN KEY ("mask_asset_id") REFERENCES "main"."assets" ("id"),
        CONSTRAINT "session_locks_created_job_id_fk" FOREIGN KEY ("created_job_id") REFERENCES "main"."edit_jobs" ("id"),
        CONSTRAINT "session_locks_anchor_fk" FOREIGN KEY ("session_id", "anchor_revision") REFERENCES "main"."revisions" ("session_id", "number"),
        CONSTRAINT "session_locks_released_ck" CHECK (("released_at" IS NULL) OR ("released_at" >= "created_at"))
      )
    `)
    await queryRunner.query('CREATE INDEX "session_locks_active_indx" ON "main"."session_locks" ("session_id") WHERE "released_at" IS NULL')
    await queryRunner.query('GRANT SELECT, INSERT, UPDATE ON main.session_locks TO visual_app')
  }
}
