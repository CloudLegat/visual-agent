import type { MigrationInterface, QueryRunner } from 'typeorm'

export class CreateOutboxEventsTable1000000000006 implements MigrationInterface {
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE "main"."outbox_events"')
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "main"."outbox_events" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "event_type" character varying(100) NOT NULL,
        "exchange_name" character varying(255) NOT NULL,
        "routing_key" character varying(255) NOT NULL,
        "payload" jsonb NOT NULL,
        "available_at" timestamptz NOT NULL DEFAULT now(),
        "published_at" timestamptz,
        "sequence" bigint GENERATED ALWAYS AS IDENTITY,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "outbox_events_id_pk" PRIMARY KEY ("id")
      )
    `)
    await queryRunner.query(`
      CREATE INDEX "outbox_events_pending_indx" ON "main"."outbox_events" ("available_at", "sequence") WHERE "published_at" IS NULL
    `)
    await queryRunner.query('GRANT SELECT, INSERT, UPDATE ON main.outbox_events TO visual_app')
  }
}
