import { setTimeout } from 'node:timers/promises'

import { Controller, Inject } from '@nestjs/common'
import { CommandBus, QueryBus } from '@nestjs/cqrs'
import { Ctx, EventPattern, Payload, RmqContext } from '@nestjs/microservices'
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino'

import type { JobFinishedMessage } from '@/modules/editing/application/dto/edit-job-message.dto'
import type { DeliveryOutcome } from '@/modules/editing/application/ports/delivery-log.port'
import type { EditingMetricsPort } from '@/modules/editing/application/ports/editing-metrics.port'
import type { JobView } from '@/modules/editing/application/ports/session-read.port'
import type { NotificationRoute } from '@/modules/editing/domain/notification-route'

import { RecordDeliveryCommand } from '@/modules/editing/application/commands/record-delivery.command'
import { jobFinishedMessageSchema } from '@/modules/editing/application/dto/edit-job-message.dto'
import { EDITING_METRICS_PORT } from '@/modules/editing/application/ports/editing-metrics.port'
import { GetJobQuery } from '@/modules/editing/application/queries/get-job.query'
import { IsDeliveredQuery } from '@/modules/editing/application/queries/is-delivered.query'
import { Owner } from '@/modules/editing/domain/owner'
import { jobFinishedRoutingKey } from '@/modules/editing/infrastructure/database/editing-sql'
import { TelegramApiError } from '@/modules/editing/infrastructure/telegram/telegram-api.error'
import { agentTexts } from '@/modules/editing/user-interface/agent/agent-texts'
import { UNKNOWN_MESSAGE } from '@/platform/messaging/rabbitmq/configs/rabbitmq-queue-options'
import { rmqAck, rmqMessage, rmqNack } from '@/platform/messaging/rabbitmq/rabbitmq-ack'

import { TelegramSessionSender } from './telegram-session-sender.service'
import { done, failureText, texts } from './telegram.presenter'

const JOB_FINISHED = 'job.finished'
const CAPTION_LIMIT = 1000

const notificationQueues: Record<NotificationRoute, string> = {
  'telegram': 'visual.telegram-notifications',
  'telegram-smoke': 'visual.telegram-smoke-notifications',
}

function agentText(job: JobView): string {
  const text = job.status === 'stale' ? agentTexts.stale : job.reply ?? failureText(job.errorCode)

  return text.slice(0, CAPTION_LIMIT)
}

function showsImage(job: JobView): boolean {
  return job.status === 'succeeded' && (job.outcome === 'applied' || job.outcome === 'undone')
}

export function notificationSubscription(route: NotificationRoute): { patterns: Record<string, string>, queue: string } {
  return { patterns: { [jobFinishedRoutingKey(route)]: JOB_FINISHED }, queue: notificationQueues[route] }
}

@Controller()
export class TelegramNotificationsController {
  public constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
    private readonly sender: TelegramSessionSender,
    @Inject(EDITING_METRICS_PORT) private readonly metrics: EditingMetricsPort,
    @InjectPinoLogger(TelegramNotificationsController.name) private readonly logger: PinoLogger,
  ) {}

  @EventPattern(JOB_FINISHED)
  public async handle(@Payload() payload: unknown, @Ctx() context: RmqContext): Promise<void> {
    const message = jobFinishedMessageSchema.safeParse(payload)
    const owner = Owner.parse(message.data?.ownerId ?? '')
    const eventId: unknown = rmqMessage(context).properties.messageId
    if (!message.success || owner.isErr() || typeof eventId !== 'string' || eventId === '') {
      this.unknown(context)

      return
    }

    try {
      await this.deliver({ chatId: Number(owner.unwrap().subject), eventId, message: message.data })
      rmqAck(context)
    } catch (err) {
      await this.failed(context, err)
    }
  }

  @EventPattern(UNKNOWN_MESSAGE)
  public unknown(@Ctx() context: RmqContext): void {
    this.logger.error('Telegram notification message parked')
    rmqNack({ context, requeue: false })
  }

  private async deliver({ chatId, eventId, message }: { chatId: number, eventId: string, message: JobFinishedMessage }): Promise<void> {
    if (await this.queryBus.execute<IsDeliveredQuery, boolean>(new IsDeliveredQuery(eventId))) {
      this.metrics.telegramUpdate('duplicate')

      return
    }

    const outcome = await this.notify(chatId, message)
    await this.commandBus.execute(new RecordDeliveryCommand({ eventId, jobId: message.jobId, outcome }))
    this.metrics.telegramUpdate(outcome === 'superseded' ? 'superseded' : 'notification')
    this.logger.info({ eventId, jobId: message.jobId, outcome }, 'Telegram notification handled')
  }

  private async notify(chatId: number, message: JobFinishedMessage): Promise<DeliveryOutcome> {
    const job = await this.queryBus.execute<GetJobQuery, JobView | null>(new GetJobQuery(message.ownerId, message.jobId))
    if (job === null || job.sessionId !== message.sessionId) return 'skipped'

    return job.operation === 'agent' ? this.agentResult(chatId, { job, message }) : this.editResult(chatId, { job, message })
  }

  private async editResult(chatId: number, { job, message }: { job: JobView, message: JobFinishedMessage }): Promise<DeliveryOutcome> {
    if (job.status === 'succeeded') return this.sendResult(chatId, { job, message })
    if (job.status === 'queued' || job.status === 'running') return 'skipped'
    await this.sender.sendText(chatId, { ...message, text: job.status === 'stale' ? texts.staleResult : failureText(job.errorCode) })

    return 'sent'
  }

  private async agentResult(chatId: number, { job, message }: { job: JobView, message: JobFinishedMessage }): Promise<DeliveryOutcome> {
    if (job.status === 'queued' || job.status === 'running') return 'skipped'
    const text = agentText(job)
    if (!showsImage(job)) {
      await this.sender.sendText(chatId, { ...message, text })

      return 'sent'
    }

    const sent = await this.sender.sendSession(chatId, { ...message, caption: text, expectedVersion: job.finishedVersion ?? -1 })

    return sent ? 'sent' : 'superseded'
  }

  private async sendResult(chatId: number, { job, message }: { job: JobView, message: JobFinishedMessage }): Promise<DeliveryOutcome> {
    if (job.finishedVersion === null) return 'superseded'
    const sent = await this.sender.sendSession(chatId, { ...message, caption: done[job.operation], expectedVersion: job.finishedVersion })

    return sent ? 'sent' : 'superseded'
  }

  private async failed(context: RmqContext, err: unknown): Promise<void> {
    this.metrics.telegramUpdate('error')
    const permanent = err instanceof TelegramApiError && err.permanent
    this.logger.error({ err, permanent }, 'Telegram notification failed')
    if (permanent) {
      rmqAck(context)

      return
    }

    await setTimeout(1000)
    rmqNack({ context, requeue: true })
  }
}
