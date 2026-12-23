import type { MigrationInterface, QueryRunner } from 'typeorm'

export class AddStudio1000000000011 implements MigrationInterface {
  public async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE main.named_objects (
        job_id uuid PRIMARY KEY REFERENCES main.edit_jobs,
        owner_id varchar(64) NOT NULL,
        label text NOT NULL,
        subject text NOT NULL,
        description text NOT NULL,
        crop bytea NOT NULL,
        mask bytea NOT NULL,
        embedding vector(512) NOT NULL
      );
      CREATE UNIQUE INDEX object_label ON main.named_objects(owner_id,lower(label));
      CREATE TABLE main.layers (
        session_id uuid NOT NULL,
        revision integer NOT NULL,
        selection bytea,
        fields jsonb,
        PRIMARY KEY(session_id,revision),
        FOREIGN KEY(session_id,revision) REFERENCES main.revisions(session_id,number)
      );
      GRANT SELECT,INSERT ON main.named_objects,main.layers TO visual_app;
      ALTER TABLE main.edit_jobs ADD COLUMN claimed_at timestamptz, ADD COLUMN accepted boolean;
      CREATE VIEW main.operation_trace AS
        SELECT id AS request_id,session_id,owner_id,base_revision,result_revision,attempts,
          extract(epoch FROM claimed_at-created_at)*1000 AS wait_ms,
          extract(epoch FROM finished_at-coalesce(claimed_at,created_at))*1000 AS work_ms,
          status,operation,outcome,error_code,turn,accepted FROM main.edit_jobs;
      GRANT SELECT ON main.operation_trace TO visual_app;
    `)
  }

  public async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP VIEW main.operation_trace; DROP TABLE main.layers,main.named_objects; ALTER TABLE main.edit_jobs DROP COLUMN claimed_at,DROP COLUMN accepted')
  }
}
