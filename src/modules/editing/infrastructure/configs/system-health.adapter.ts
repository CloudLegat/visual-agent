import type { DataSource } from 'typeorm'

import { Injectable } from '@nestjs/common'
import { connect } from 'amqplib'

import type { HealthReport, SystemHealthPort } from '@/modules/editing/application/ports/system-health.port'

import { DatabaseModule } from '@/platform/database/database.module'
import { RabbitMQConsumerConfig } from '@/platform/messaging/rabbitmq/configs/rabbitmq-consumer.config'

import { MlConfig } from './ml.config'

@Injectable()
export class SystemHealthAdapter implements SystemHealthPort {
  public constructor(
    @DatabaseModule.InjectDataSource() private readonly dataSource: DataSource,
    private readonly broker: RabbitMQConsumerConfig,
    private readonly ml: MlConfig,
  ) {}

  public async check(timeoutMs: number): Promise<HealthReport> {
    const [database, rabbitmq, ml] = await Promise.all([this.database(), this.rabbitmq(timeoutMs), this.mlService(timeoutMs)])

    return { database, ml, rabbitmq }
  }

  private async database(): Promise<boolean> {
    return this.dataSource.query('SELECT 1').then(() => true, () => false)
  }

  private async mlService(timeoutMs: number): Promise<boolean> {
    const response = await fetch(`${this.ml.baseUrl}/health`, { signal: AbortSignal.timeout(timeoutMs) }).catch(() => undefined)

    return response?.ok === true
  }

  private async rabbitmq(timeoutMs: number): Promise<boolean> {
    try {
      const connection = await connect(this.broker.url, { timeout: timeoutMs })
      await connection.close()

      return true
    } catch {
      return false
    }
  }
}
