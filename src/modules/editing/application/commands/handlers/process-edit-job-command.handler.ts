import { Inject } from '@nestjs/common'
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs'
import { Err, Ok, type Result } from 'oxide.ts'

import type { JobOutcome } from '@/modules/editing/application/ports/editing-metrics.port'
import type { EditingSettingsPort } from '@/modules/editing/application/ports/editing-settings.port'
import type { AgentTurnRecord, ClaimedJob, EditingStorePort, JobUnitOfWork, StoredImage } from '@/modules/editing/application/ports/editing-store.port'
import type { MlEditError, MlEditOutput, MlEditPort } from '@/modules/editing/application/ports/ml-edit.port'
import type { EditOperation } from '@/modules/editing/domain/edit-session'

import { AgentTurnRunner, refusal } from '@/modules/editing/application/agent/agent-turn-runner'
import { ProcessEditJobCommand } from '@/modules/editing/application/commands/process-edit-job.command'
import { LockedUndoError } from '@/modules/editing/application/errors/locked-undo.error'
import { MlRejectedError } from '@/modules/editing/application/errors/ml-rejected.error'
import { EDITING_SETTINGS_PORT } from '@/modules/editing/application/ports/editing-settings.port'
import { EDITING_STORE_PORT } from '@/modules/editing/application/ports/editing-store.port'
import { ML_EDIT_PORT } from '@/modules/editing/application/ports/ml-edit.port'
import { EditSession } from '@/modules/editing/domain/edit-session'
import { inspectPng } from '@/modules/editing/domain/image-format'

import { recordJobFailure } from './job-failure'

export interface ProcessedJob {
  operation: EditOperation | 'unknown'
  outcome: JobOutcome
}

interface ValidOutput {
  image: StoredImage
  mask: StoredImage
}

type JobOutput = Result<AgentTurnRecord | ValidOutput, MlEditError>

function isTurn(output: AgentTurnRecord | ValidOutput): output is AgentTurnRecord {
  return 'outcome' in output
}

function discardedTrace(output: JobOutput | undefined): object | null {
  if (output === undefined || output.isErr()) return null
  const value = output.unwrap()

  return isTurn(value) ? value.turn : null
}

function validateOutput(output: MlEditOutput): Result<ValidOutput, MlRejectedError> {
  const image = inspectPng(output.image)
  const mask = inspectPng(output.mask)
  if (image.isErr() || mask.isErr()) return Err(new MlRejectedError('invalid_output', 'The ML response is not a pair of PNG images'))

  return Ok({ image: { bytes: output.image, info: image.unwrap() }, mask: { bytes: output.mask, info: mask.unwrap() } })
}

@CommandHandler(ProcessEditJobCommand)
export class ProcessEditJobCommandHandler implements ICommandHandler<ProcessEditJobCommand, ProcessedJob> {
  public constructor(
    @Inject(EDITING_STORE_PORT) private readonly store: EditingStorePort,
    @Inject(ML_EDIT_PORT) private readonly ml: MlEditPort,
    @Inject(EDITING_SETTINGS_PORT) private readonly settings: EditingSettingsPort,
    private readonly agent: AgentTurnRunner,
  ) { }

  public async execute({ message }: ProcessEditJobCommand): Promise<ProcessedJob> {
    const claimed = await this.store.claimJob(message)
    if (claimed === null) return { operation: 'unknown', outcome: 'duplicate' }
    const output = EditSession.isCurrent(claimed.baseVersion, claimed.sessionVersion) ? await this.run(claimed) : undefined
    const outcome = await this.store.inJob(claimed.id, async (uow) => this.record(uow, { claimed, output }))

    return { operation: claimed.operation, outcome: outcome ?? 'duplicate' }
  }

  private async run(claimed: ClaimedJob): Promise<JobOutput> {
    if (claimed.agent === null) return (await this.ml.edit(claimed)).andThen(validateOutput)

    return this.agent.run({ ...claimed.agent, image: claimed.image })
  }

  private async record(uow: JobUnitOfWork, { claimed, output }: { claimed: ClaimedJob, output: JobOutput | undefined }): Promise<JobOutcome> {
    if (uow.job.status !== 'running' || uow.job.attempts !== claimed.attempts) return 'duplicate'
    if (output === undefined || !EditSession.isCurrent(uow.job.baseVersion, uow.session.version)) {
      await uow.markStale(discardedTrace(output))

      return 'stale'
    }

    if (output.isErr()) return recordJobFailure(uow, { error: output.unwrapErr(), maxAttempts: this.settings.jobMaxAttempts })

    return this.apply(uow, output.unwrap())
  }

  private async apply(uow: JobUnitOfWork, output: AgentTurnRecord | ValidOutput): Promise<JobOutcome> {
    if (isTurn(output)) return this.finishTurn(uow, output)
    const guarded = new EditSession(uow.session).guardLocks(uow.job.operation)
    if (guarded.isErr()) {
      await uow.fail({ code: 'locked', message: guarded.unwrapErr().message })

      return 'failed'
    }

    const { image, mask } = output
    if (uow.job.operation === 'segment') await uow.applySelection({ mask, overlay: image })
    else await uow.applyRevision({ image, keepSelection: uow.job.operation === 'move', mask })

    return 'succeeded'
  }

  private async finishTurn(uow: JobUnitOfWork, turn: AgentTurnRecord): Promise<JobOutcome> {
    const undo = turn.outcome === 'undone' ? new EditSession(uow.session).undo() : Ok(0)
    const refused = undo.isErr() ? refusal(undo.unwrapErr() instanceof LockedUndoError ? 'undo_locked' : 'nothing_to_undo', { turn: turn.turn }) : null
    await uow.finishTurn(refused ?? turn)

    return 'succeeded'
  }
}
