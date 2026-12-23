import { Inject } from '@nestjs/common'
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs'

import type { EditingSettingsPort } from '@/modules/editing/application/ports/editing-settings.port'
import type { EditingStorePort, JobUnitOfWork } from '@/modules/editing/application/ports/editing-store.port'

import { RecoverJobsCommand } from '@/modules/editing/application/commands/recover-jobs.command'
import { MlUnavailableError } from '@/modules/editing/application/errors/ml-unavailable.error'
import { EDITING_SETTINGS_PORT } from '@/modules/editing/application/ports/editing-settings.port'
import { EDITING_STORE_PORT } from '@/modules/editing/application/ports/editing-store.port'

import { recordJobFailure } from './job-failure'

export type RecoveryOutcome = 'failed' | 'requeued' | 'retry' | 'skipped'

@CommandHandler(RecoverJobsCommand)
export class RecoverJobsCommandHandler implements ICommandHandler<RecoverJobsCommand, Record<RecoveryOutcome, number>> {
  public constructor(
    @Inject(EDITING_STORE_PORT) private readonly store: EditingStorePort,
    @Inject(EDITING_SETTINGS_PORT) private readonly settings: EditingSettingsPort,
  ) {}

  public async execute({ limit }: RecoverJobsCommand): Promise<Record<RecoveryOutcome, number>> {
    const totals: Record<RecoveryOutcome, number> = { failed: 0, requeued: 0, retry: 0, skipped: 0 }
    const jobIds = await this.store.recoverableJobs({ limit, stuckAfterMs: this.settings.stuckJobMs })
    for (const jobId of jobIds) {
      const outcome = await this.store.inJob(jobId, async (uow) => this.recover(uow)) ?? 'skipped'
      totals[outcome] += 1
    }

    return totals
  }

  private async recover(uow: JobUnitOfWork): Promise<RecoveryOutcome> {
    const { job } = uow
    if (job.status === 'running' && job.leaseExpired) return this.expire(uow)
    if (job.status !== 'queued' || !job.stuck) return 'skipped'
    await uow.republish()

    return 'requeued'
  }

  private async expire(uow: JobUnitOfWork): Promise<RecoveryOutcome> {
    const error = new MlUnavailableError('lease_expired', 'The worker stopped before finishing the job')
    const outcome = await recordJobFailure(uow, { error, maxAttempts: this.settings.jobMaxAttempts })

    return outcome === 'retry' ? 'retry' : 'failed'
  }
}
