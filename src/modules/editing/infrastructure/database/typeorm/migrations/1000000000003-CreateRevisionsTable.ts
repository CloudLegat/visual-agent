import type { MigrationInterface, QueryRunner } from 'typeorm'

export class CreateRevisionsTable1000000000003 implements MigrationInterface {
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE "main"."revisions"')
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "main"."revisions" (
        "session_id" uuid NOT NULL,
        "number" integer NOT NULL,
        "parent_number" integer,
        "operation" character varying(16) NOT NULL,
        "image_asset_id" uuid NOT NULL,
        "result_mask_asset_id" uuid,
        "job_id" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "revisions_session_id_number_pk" PRIMARY KEY ("session_id", "number"),
        CONSTRAINT "revisions_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "main"."edit_sessions" ("id"),
        CONSTRAINT "revisions_parent_fk" FOREIGN KEY ("session_id", "parent_number") REFERENCES "main"."revisions" ("session_id", "number"),
        CONSTRAINT "revisions_image_asset_id_fk" FOREIGN KEY ("image_asset_id") REFERENCES "main"."assets" ("id"),
        CONSTRAINT "revisions_result_mask_asset_id_fk" FOREIGN KEY ("result_mask_asset_id") REFERENCES "main"."assets" ("id"),
        CONSTRAINT "revisions_operation_ck" CHECK ("operation" IN ('upload', 'remove', 'move')),
        CONSTRAINT "revisions_lineage_ck" CHECK (("operation" = 'upload') = ("parent_number" IS NULL))
      )
    `)
    await queryRunner.query(`
      CREATE TRIGGER "revisions_immutable_trg" BEFORE UPDATE OR DELETE ON "main"."revisions"
      FOR EACH ROW EXECUTE FUNCTION "main"."forbid_mutation"()
    `)
    await queryRunner.query('GRANT SELECT, INSERT ON main.revisions TO visual_app')
  }
}
