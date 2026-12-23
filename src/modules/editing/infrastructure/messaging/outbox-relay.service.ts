import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino'
import { DataSource, type EntityManager, IsNull, LessThanOrEqual } from 'typeorm'

import type { EditingMetricsPort } from '@/modules/editing/application/ports/editing-metrics.port'
import type { RabbitMQPublisherPort } from '@/platform/messaging/rabbitmq/rabbitmq-publisher.port'

import { EDITING_METRICS_PORT } from '@/modules/editing/application/ports/editing-metrics.port'
import { OutboxEventEntity } from '@/modules/editing/infrastructure/database/typeorm/entities/outbox-event.entity'
import { DatabaseModule } from '@/platform/database/database.module'
import { RABBITMQ_PUBLISHER_PORT } from '@/platform/messaging/rabbitmq/rabbitmq-publisher.port'

const RELAY_INTERVAL_MS = 500
const BATCH_SIZE = 50

@Injectable()
export class OutboxRelayService implements OnModuleDestroy, OnModuleInit {
  private intervalId: NodeJS.Timeout | undefined
  private relayRunning: Promise<void> | undefined

  public constructor(
    @DatabaseModule.InjectDataSource()
    private readonly dataSource: DataSource,
    @Inject(RABBITMQ_PUBLISHER_PORT)
    private readonly publisher: RabbitMQPublisherPort,
    @Inject(EDITING_METRICS_PORT)
    private readonly metrics: EditingMetricsPort,
    @InjectPinoLogger(OutboxRelayService.name)
    private readonly logger: PinoLogger,
  ) {}

  public async onModuleDestroy(): Promise<void> {
    clearInterval(this.intervalId)
    await this.relayRunning
  }

  public onModuleInit(): void {
    this.intervalId = setInterval(() => {
      this.relayRunning ??= this.relayBatch().finally(() => {
        this.relayRunning = undefined
      })
    }, RELAY_INTERVAL_MS)
  }

  private async publishAndMark(manager: EntityManager, event: OutboxEventEntity): Promise<boolean> {
    try {
      await this.publisher.publish([{
        body: Buffer.from(JSON.stringify(event.payload)),
        exchange: event.exchangeName,
        options: { contentType: 'application/json', messageId: event.id, timestamp: Math.floor(event.createdAt.getTime() / 1000), type: event.eventType },
        routingKey: event.routingKey,
      }])
    } catch (err) {
      this.logger.error({ err, eventId: event.id, eventType: event.eventType }, 'Failed to relay outbox event')

      return false
    }

    const marked = await manager.update(OutboxEventEntity, { id: event.id }, { publishedAt: new Date() })
    if (marked.affected !== 1) throw new Error(`Could not mark outbox event ${event.id} as published`)

    return true
  }

  private async relayBatch(): Promise<void> {
    try {
      const { failed, published } = await this.dataSource.transaction('READ COMMITTED', async (manager) => this.publishPending(manager))
      this.metrics.outboxPublished(published)
      if (failed) this.metrics.outboxPassFailed()
    } catch (err) {
      this.metrics.outboxPassFailed()
      this.logger.error({ err }, 'Outbox relay pass failed')
    }
  }

  private async publishPending(manager: EntityManager): Promise<{ failed: boolean, published: number }> {
    await manager.query("SET LOCAL lock_timeout = '3s'")
    await manager.query("SET LOCAL idle_in_transaction_session_timeout = '20s'")
    const [lock] = await manager.query<{ acquired: boolean }[]>(
      "SELECT pg_try_advisory_xact_lock(hashtextextended('main.outbox_events relay', 0)) AS acquired",
    )
    if (lock?.acquired !== true) return { failed: false, published: 0 }
    const events = await manager.find(OutboxEventEntity, {
      order: { sequence: 'ASC' },
      take: BATCH_SIZE,
      where: { availableAt: LessThanOrEqual(new Date()), publishedAt: IsNull() },
    })
    let published = 0
    for (const event of events) {
      if (!await this.publishAndMark(manager, event)) return { failed: true, published }
      published++
    }

    return { failed: false, published }
  }
}
