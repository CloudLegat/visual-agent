import type { MigrationInterface, QueryRunner } from 'typeorm'

export class CreateEditSessionsTable1000000000002 implements MigrationInterface {
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE "main"."edit_sessions"')
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "main"."edit_sessions" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "owner_id" character varying(64) NOT NULL,
        "idempotency_key" character varying(128) NOT NULL,
        "head_revision" integer NOT NULL,
        "latest_revision" integer NOT NULL,
        "version" integer NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "edit_sessions_id_pk" PRIMARY KEY ("id"),
        CONSTRAINT "edit_sessions_owner_id_idempotency_key_uk" UNIQUE ("owner_id", "idempotency_key"),
        CONSTRAINT "edit_sessions_head_ck" CHECK ("head_revision" BETWEEN 1 AND "latest_revision")
      )
    `)
    await queryRunner.query('GRANT SELECT, INSERT, UPDATE ON main.edit_sessions TO visual_app')
  }
}
