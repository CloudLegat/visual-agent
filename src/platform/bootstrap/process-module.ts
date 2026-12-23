import { type DynamicModule, Module } from '@nestjs/common'

import type { BootstrapMode } from '@/platform/bootstrap/types/bootstrap-mode'

import { getModules } from '@/modules/get-modules'
import { DatabaseModule } from '@/platform/database/database.module'
import { PinoLoggerModule } from '@/platform/logging/pino-logger.module'
import { PrometheusMetricsModule } from '@/platform/metrics/prometheus/prometheus-metrics.module'

@Module({})
export class ProcessModule {
  public static forRootAsync({ envs, mode }: { envs: NodeJS.ProcessEnv, mode: BootstrapMode }): DynamicModule {
    return {
      imports: [
        PinoLoggerModule.forRootAsync({ envs }),
        DatabaseModule.forRootAsync({ envs }),
        PrometheusMetricsModule,
        ...getModules({ envs, mode }),
      ],
      module: ProcessModule,
    }
  }
}
