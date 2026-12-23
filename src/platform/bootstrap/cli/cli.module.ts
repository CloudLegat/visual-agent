import { type DynamicModule, Module } from '@nestjs/common'
import { ConsoleModule } from 'nestjs-console'

import { getModules } from '@/modules/get-modules'
import { DatabaseModule } from '@/platform/database/database.module'
import { LoggerLevel } from '@/platform/logging/configs/envs/logger.env'
import { PinoLoggerModule } from '@/platform/logging/pino-logger.module'

@Module({})
export class CliModule {
  public static forRootAsync({ envs }: { envs: NodeJS.ProcessEnv }): DynamicModule {
    return {
      imports: [
        ConsoleModule,
        PinoLoggerModule.forRootAsync({ envs: { ...envs, LOG_LEVEL: envs['LOG_LEVEL'] ?? LoggerLevel.warn } }),
        DatabaseModule.forRootAsync({ envs }),
        ...getModules({ envs, mode: 'cli' }),
      ],
      module: CliModule,
    }
  }
}
