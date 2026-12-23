import type { Message } from 'amqplib'

import { setTimeout } from 'node:timers/promises'

import { Controller, Inject } from '@nestjs/common'
import { CommandBus } from '@nestjs/cqrs'
import { Ctx, EventPattern, Payload, RmqContext } from '@nestjs/microservices'
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino'

import type { ProcessedJob } from '@/modules/editing/application/commands/handlers/process-edit-job-command.handler'
import type { EditingMetricsPort } from '@/modules/editing/application/ports/editing-metrics.port'

import { ProcessEditJobCommand } from '@/modules/editing/application/commands/process-edit-job.command'
import { editJobMessageSchema } from '@/modules/editing/application/dto/edit-job-message.dto'
import { EDITING_METRICS_PORT } from '@/modules/editing/application/ports/editing-metrics.port'
import { EDIT_REQUESTED } from '@/modules/editing/infrastructure/database/editing-sql'
import { UNKNOWN_MESSAGE } from '@/platform/messaging/rabbitmq/configs/rabbitmq-queue-options'
import { rmqAck, rmqMessage, rmqNack } from '@/platform/messaging/rabbitmq/rabbitmq-ack'

export const EDIT_JOB_PATTERNS = { [EDIT_REQUESTED]: EDIT_REQUESTED } as const

function deliveryCount(message: Message): number {
  const count: unknown = message.properties.headers?.['x-delivery-count']

  return typeof count === 'number' ? count : 0
}

@Controller()
export class EditJobsController {
  public constructor(
    private readonly commandBus: CommandBus,
    @Inject(EDITING_METRICS_PORT) private readonly metrics: EditingMetricsPort,
    @InjectPinoLogger(EditJobsController.name) private readonly logger: PinoLogger,
  ) {}

  @EventPattern(EDIT_REQUESTED)
  public async handle(@Payload() payload: unknown, @Ctx() context: RmqContext): Promise<void> {
    const parsed = editJobMessageSchema.safeParse(payload)
    if (!parsed.success) { this.park(context, 'invalid_payload')

 return }

    try {
      const processed = await this.commandBus.execute<ProcessEditJobCommand, ProcessedJob>(new ProcessEditJobCommand(parsed.data))
      this.metrics.jobProcessed(processed.operation, processed.outcome)
      this.logger.info({ ...parsed.data, ...processed }, 'Edit job delivery processed')
      rmqAck(context)
    } catch (error) {
      this.metrics.jobProcessed('unknown', 'retry')
      this.logger.error({ ...parsed.data, err: error }, 'Edit job delivery failed, requeueing')
      await setTimeout(250 * Math.min(deliveryCount(rmqMessage(context)) + 1, 8))
      rmqNack({ context, requeue: true })
    }
  }

  @EventPattern(UNKNOWN_MESSAGE)
  public unknown(@Ctx() context: RmqContext): void {
    this.park(context, 'unknown_routing_key')
  }

  private park(context: RmqContext, reason: string): void {
    this.metrics.jobProcessed('unknown', 'failed')
    this.logger.error({ messageId: rmqMessage(context).properties.messageId as unknown, reason }, 'Edit job message parked')
    rmqNack({ context, requeue: false })
  }
}
