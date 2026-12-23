import path from 'node:path'

import { DynamicModule, Module } from '@nestjs/common'
import { getDataSourceToken, InjectDataSource, InjectRepository, TypeOrmModule, type TypeOrmModuleOptions } from '@nestjs/typeorm'

import { ZodConfigModule } from '@/platform/config/zod-config.module'

import { DbConfig } from './configs/db.config'
import { DbEnv } from './configs/envs/db.env'

@Module({})
export class DatabaseModule {
  private static readonly connectionName = 'internal'

  public static forFeature(entities: Required<Parameters<(typeof TypeOrmModule)['forFeature']>[0]>): DynamicModule {
    return {
      exports: [TypeOrmModule],
      imports: [TypeOrmModule.forFeature(entities, DatabaseModule.connectionName)],
      module: DatabaseModule,
    }
  }

  public static forRootAsync({ envs }: { envs: NodeJS.ProcessEnv }): DynamicModule {
    const typeormRootDirs = path.join(__dirname, '../../**/typeorm')
    const connection = { name: DatabaseModule.connectionName }

    return {
      imports: [
        TypeOrmModule.forRootAsync({
          imports: [ZodConfigModule.forFeature({ configs: [DbConfig], source: envs, zodEnvs: [DbEnv] })],
          inject: [DbConfig],
          ...connection,
          useFactory: (dbConfig: DbConfig): TypeOrmModuleOptions => {
            const pathToEntities = path.join(typeormRootDirs, 'entities/**/*.entity.{ts,js}')

            return {
              entities: [pathToEntities],
              ...dbConfig.createDataSourceOptions(),
              // TypeOrmCoreModule uses its resolved options to find the named pool on shutdown.
              ...connection,
            }
          },
        }),
      ],
      module: DatabaseModule,
    }
  }

  public static dataSourceToken(): ReturnType<typeof getDataSourceToken> {
    return getDataSourceToken(DatabaseModule.connectionName)
  }

  public static InjectDataSource(): ReturnType<typeof InjectDataSource> {
    return InjectDataSource(DatabaseModule.connectionName)
  }

  public static InjectRepository(entity: Parameters<typeof InjectRepository>[0]): ReturnType<typeof InjectRepository> {
    return InjectRepository(entity, DatabaseModule.connectionName)
  }
}
