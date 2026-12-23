import type { MigrationInterface, QueryRunner } from 'typeorm'

export class AddLighting1000000000012 implements MigrationInterface {
  public async up(runner: QueryRunner): Promise<void> {
    await runner.query("ALTER TABLE main.layers ADD COLUMN lighting text[] NOT NULL DEFAULT '{}'")
  }

  public async down(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE main.layers DROP COLUMN lighting')
  }
}
