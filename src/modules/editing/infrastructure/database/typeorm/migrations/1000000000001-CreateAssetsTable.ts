import type { MigrationInterface, QueryRunner } from 'typeorm'

export class CreateAssetsTable1000000000001 implements MigrationInterface {
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE "main"."assets"')
    await queryRunner.query('DROP FUNCTION "main"."forbid_mutation"()')
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE FUNCTION "main"."forbid_mutation"() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
      END
      $$
    `)
    await queryRunner.query(`
      CREATE TABLE "main"."assets" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "owner_id" character varying(64) NOT NULL,
        "kind" character varying(16) NOT NULL,
        "mime_type" character varying(32) NOT NULL,
        "width" integer NOT NULL,
        "height" integer NOT NULL,
        "byte_size" integer NOT NULL,
        "sha256" character(64) NOT NULL,
        "content" bytea NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "assets_id_pk" PRIMARY KEY ("id"),
        CONSTRAINT "assets_kind_ck" CHECK ("kind" IN ('image', 'mask', 'overlay')),
        CONSTRAINT "assets_size_ck" CHECK ("width" > 0 AND "height" > 0 AND "byte_size" = octet_length("content"))
      )
    `)
    await queryRunner.query('CREATE INDEX "assets_owner_id_indx" ON "main"."assets" ("owner_id")')
    await queryRunner.query(`
      CREATE TRIGGER "assets_immutable_trg" BEFORE UPDATE OR DELETE ON "main"."assets"
      FOR EACH ROW EXECUTE FUNCTION "main"."forbid_mutation"()
    `)
    await queryRunner.query('GRANT SELECT, INSERT ON main.assets TO visual_app')
  }
}
