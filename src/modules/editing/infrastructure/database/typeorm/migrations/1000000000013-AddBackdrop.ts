import type { MigrationInterface, QueryRunner } from 'typeorm'

export class AddBackdrop1000000000013 implements MigrationInterface {
  public async up(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE main.layers ADD COLUMN backdrop bytea')
  }

  public async down(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE main.layers DROP COLUMN backdrop')
  }
}
