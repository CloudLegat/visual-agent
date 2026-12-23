import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'
import { CommandBus } from '@nestjs/cqrs'
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino'

import type { RecoveryOutcome } from '@/modules/editing/application/commands/handlers/recover-jobs-command.handler'

import { RecoverJobsCommand } from '@/modules/editing/application/commands/recover-jobs.command'

const RECOVERY_INTERVAL_MS = 30_000

@Injectable()
export class JobRecoveryService implements OnModuleDestroy, OnModuleInit {
  private intervalId: NodeJS.Timeout | undefined
  private running: Promise<void> | undefined

  public constructor(
    private readonly commandBus: CommandBus,
    @InjectPinoLogger(JobRecoveryService.name) private readonly logger: PinoLogger,
  ) {}

  public async onModuleDestroy(): Promise<void> {
    clearInterval(this.intervalId)
    await this.running
  }

  public onModuleInit(): void {
    this.intervalId = setInterval(() => {
      this.running ??= this.recover().finally(() => {
        this.running = undefined
      })
    }, RECOVERY_INTERVAL_MS)
  }

  private async recover(): Promise<void> {
    try {
      const totals = await this.commandBus.execute<RecoverJobsCommand, Record<RecoveryOutcome, number>>(new RecoverJobsCommand())
      if (totals.failed + totals.requeued + totals.retry > 0) this.logger.warn({ totals }, 'Recovered interrupted edit jobs')
    } catch (err) {
      this.logger.error({ err }, 'Edit job recovery pass failed')
    }
  }
}
