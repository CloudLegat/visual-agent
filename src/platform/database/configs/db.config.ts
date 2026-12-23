import { Injectable } from '@nestjs/common'
import { DataSourceOptions } from 'typeorm'

import { CustomNamingStrategy } from '@/libs/typeorm/naming-strategy'

import { DbEnv } from './envs/db.env'

@Injectable()
export class DbConfig {
  public constructor(private readonly dbEnv: DbEnv) {}

  public createDataSourceOptions(): DataSourceOptions {
    return {
      database: this.dbEnv.DB_DATABASE,
      extra: {
        connectionTimeoutMillis: 3000,
        max: this.dbEnv.DB_POOL_SIZE,
        ssl: this.dbEnv.DB_SSL ? {
          ca: this.dbEnv.DB_SSL_CA,
          rejectUnauthorized: true,
        } : false,
      },
      host: this.dbEnv.DB_HOST,
      installExtensions: false,
      namingStrategy: new CustomNamingStrategy(),
      password: this.dbEnv.DB_PASSWORD,
      port: this.dbEnv.DB_PORT,
      schema: 'main',
      subscribers: [],
      type: 'postgres',
      username: this.dbEnv.DB_USERNAME,
      uuidExtension: 'pgcrypto',
    } as const
  }
}
