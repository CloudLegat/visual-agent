import type { MigrationInterface, QueryRunner } from 'typeorm'

export class CreateSelectionsTable1000000000004 implements MigrationInterface {
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE "main"."selections"')
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "main"."selections" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "session_id" uuid NOT NULL,
        "revision_number" integer NOT NULL,
        "mask_asset_id" uuid NOT NULL,
        "overlay_asset_id" uuid,
        "job_id" uuid,
        "sequence" bigint GENERATED ALWAYS AS IDENTITY,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "selections_id_pk" PRIMARY KEY ("id"),
        CONSTRAINT "selections_revision_fk" FOREIGN KEY ("session_id", "revision_number") REFERENCES "main"."revisions" ("session_id", "number"),
        CONSTRAINT "selections_mask_asset_id_fk" FOREIGN KEY ("mask_asset_id") REFERENCES "main"."assets" ("id"),
        CONSTRAINT "selections_overlay_asset_id_fk" FOREIGN KEY ("overlay_asset_id") REFERENCES "main"."assets" ("id")
      )
    `)
    await queryRunner.query('CREATE INDEX "selections_revision_indx" ON "main"."selections" ("session_id", "revision_number", "sequence" DESC)')
    await queryRunner.query(`
      CREATE TRIGGER "selections_immutable_trg" BEFORE UPDATE OR DELETE ON "main"."selections"
      FOR EACH ROW EXECUTE FUNCTION "main"."forbid_mutation"()
    `)
    await queryRunner.query('GRANT SELECT, INSERT ON main.selections TO visual_app')
  }
}
