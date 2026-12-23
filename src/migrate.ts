import 'reflect-metadata'

import { createMigrationDataSource } from '@/platform/database/migration-data-source'
import { serializeLogError } from '@/platform/logging/serialize-log-error'

async function migrate(): Promise<void> {
  const database = createMigrationDataSource(process.env)
  await database.initialize()
  try {
    const applied = await database.runMigrations()
    const names = applied.map(({ name }) => name).join(', ')
    process.stdout.write(applied.length > 0 ? `Applied database migrations: ${names}\n` : 'No pending database migrations\n')
  } finally {
    await database.destroy()
  }
}

migrate().catch((error: unknown) => {
  process.stderr.write(`${JSON.stringify({ err: serializeLogError(error), msg: 'Database migration failed' })}\n`)
  process.exitCode = 1
})
