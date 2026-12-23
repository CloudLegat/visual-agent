import path from 'node:path'

import { DataSource } from 'typeorm'

import { DbConfig } from './configs/db.config'
import { DbEnv } from './configs/envs/db.env'

export function createMigrationDataSource(envs: NodeJS.ProcessEnv): DataSource {
  const config = new DbConfig(DbEnv.schema.parse(envs))
  const typeormRootDirs = path.join(__dirname, '../../modules/**/typeorm')

  return new DataSource({
    ...config.createDataSourceOptions(),
    entities: [path.join(typeormRootDirs, 'entities/**/*.entity.{ts,js}')],
    migrations: [path.join(typeormRootDirs, 'migrations/*{.ts,.js}')],
  })
}
