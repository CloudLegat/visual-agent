import type { INestMicroservice } from '@nestjs/common'
import type { MicroserviceOptions } from '@nestjs/microservices'
import type { DataSource } from 'typeorm'

import { NestApplicationContextOptions } from '@nestjs/common/interfaces/nest-application-context-options.interface'
import { NestFactory } from '@nestjs/core'
import { Logger } from 'nestjs-pino'

import type { BootstrapMode } from '@/platform/bootstrap/types/bootstrap-mode'
import type { RabbitMQMicroserviceConfig } from '@/platform/messaging/rabbitmq/configs/rabbitmq-consumer.config'

import { DatabaseModule } from '@/platform/database/database.module'
import { MetricsEnv } from '@/platform/metrics/prometheus/configs/envs/metrics.env'
import { MetricsConfig } from '@/platform/metrics/prometheus/configs/metrics.config'
import { PrometheusMetrics } from '@/platform/metrics/prometheus/prometheus-metrics.module'

import { ConsumerReadiness } from './consumer/consumer-readiness'
import { ProcessModule } from './process-module'

export const startMicroservice = async (
  { envs, mode }: { envs: NodeJS.ProcessEnv, mode: Exclude<BootstrapMode, 'cli' | 'mcp'> },
  rabbitmq: RabbitMQMicroserviceConfig,
): Promise<INestMicroservice> => {
  const metricsConfig = new MetricsConfig(MetricsEnv.schema.parse(envs))
  const app = await NestFactory.createMicroservice<MicroserviceOptions>(
    ProcessModule.forRootAsync({ envs, mode }), Object.assign(new NestApplicationContextOptions(), rabbitmq.options, { bufferLogs: true }),
  )
  const logger = app.get(Logger)
  app.useLogger(logger)
  app.enableShutdownHooks()

  try {
    await app.listen()
    const readiness = new ConsumerReadiness(app.get<DataSource>(DatabaseModule.dataSourceToken()), rabbitmq.options.strategy)
    await app.get(PrometheusMetrics).start(metricsConfig.port, async () => readiness.check())
    logger.log(`${mode} listening on ${rabbitmq.name}`)

    return app
  } catch (error) {
    await app.close()
    throw error
  }
}
