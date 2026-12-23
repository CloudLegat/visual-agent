import { setTimeout } from 'node:timers/promises'

import { Inject, Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common'
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino'

import type { EditingMetricsPort } from '@/modules/editing/application/ports/editing-metrics.port'
import type { TelegramUpdate } from '@/modules/editing/infrastructure/telegram/telegram-update.dto'

import { EDITING_METRICS_PORT } from '@/modules/editing/application/ports/editing-metrics.port'
import { TelegramBotApiAdapter } from '@/modules/editing/infrastructure/telegram/telegram-bot-api.adapter'

import { TelegramUpdatesService } from './telegram-updates.service'

const MAX_BACKOFF_MS = 30_000

@Injectable()
export class TelegramPollerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly stop = new AbortController()
  private loop: Promise<void> | undefined

  public constructor(
    private readonly api: TelegramBotApiAdapter,
    private readonly updates: TelegramUpdatesService,
    @Inject(EDITING_METRICS_PORT) private readonly metrics: EditingMetricsPort,
    @InjectPinoLogger(TelegramPollerService.name) private readonly logger: PinoLogger,
  ) {}

  public onApplicationBootstrap(): void {
    this.loop = this.poll()
  }

  public async onApplicationShutdown(): Promise<void> {
    this.stop.abort()
    await this.loop
  }

  private async poll(): Promise<void> {
    let cursor: { backoff: number, offset: number | undefined } = { backoff: 1000, offset: undefined }
    while (!this.stop.signal.aborted) cursor = await this.pollOnce(cursor)
  }

  private async pollOnce({ backoff, offset }: { backoff: number, offset: number | undefined }): Promise<{ backoff: number, offset: number | undefined }> {
    try {
      const received = await this.api.receive(offset, this.stop.signal)
      for (const update of received.updates) await this.dispatch(update)

      return { backoff: 1000, offset: received.nextOffset }
    } catch (err) {
      return { backoff: await this.pause(err, backoff), offset }
    }
  }

  private async dispatch(update: TelegramUpdate): Promise<void> {
    try {
      await this.updates.handle(update)
    } catch (err) {
      this.metrics.telegramUpdate('error')
      this.logger.error({ err, updateId: update.update_id }, 'Telegram update failed')
    }
  }

  private async pause(err: unknown, backoff: number): Promise<number> {
    if (this.stop.signal.aborted) return backoff
    this.logger.warn({ err }, 'Telegram polling failed, backing off')
    await setTimeout(backoff, undefined, { signal: this.stop.signal }).catch(() => undefined)

    return Math.min(backoff * 2, MAX_BACKOFF_MS)
  }
}
