import { Inject } from '@nestjs/common'
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs'
import { Err, Ok, type Result } from 'oxide.ts'

import type { EditingStorePort, KnownJob, SessionUnitOfWork } from '@/modules/editing/application/ports/editing-store.port'
import type { JobPlanError, UndoError } from '@/modules/editing/domain/edit-session'

import { UNDONE_REPLY, unlockedReply } from '@/modules/editing/application/agent/agent-reply'
import { SubmitInstructionCommand } from '@/modules/editing/application/commands/submit-instruction.command'
import { InvalidInstructionError } from '@/modules/editing/application/errors/invalid-instruction.error'
import { SessionNotFoundError } from '@/modules/editing/application/errors/session-not-found.error'
import { EDITING_STORE_PORT } from '@/modules/editing/application/ports/editing-store.port'
import { parseDirect } from '@/modules/editing/domain/agent/direct-command'
import { isAllLabel, labelsMatch } from '@/modules/editing/domain/agent/lock-label'
import { MAX_TEXT_LENGTH } from '@/modules/editing/domain/agent/plan-step'
import { EditSession } from '@/modules/editing/domain/edit-session'

export type SubmitOutcome =
  | { created: boolean, jobId: string, kind: 'queued' }
  | { jobId: string, kind: 'undone', replayed: boolean, revision: number, version: number }
  | { jobId: string, kind: 'unlocked', labels: string[], replayed: boolean, target: string | null, version: number }

export type SubmitInstructionError = InvalidInstructionError | JobPlanError | SessionNotFoundError | UndoError

type Request = SubmitInstructionCommand['request']

function replayed(job: KnownJob): SubmitOutcome {
  const base = { jobId: job.id, replayed: true, version: job.version ?? -1 }
  if (job.direct === null) return { created: false, jobId: job.id, kind: 'queued' }

  return { ...base, ...job.direct }
}

@CommandHandler(SubmitInstructionCommand)
export class SubmitInstructionCommandHandler implements ICommandHandler<SubmitInstructionCommand, Result<SubmitOutcome, SubmitInstructionError>> {
  public constructor(@Inject(EDITING_STORE_PORT) private readonly store: EditingStorePort) {}

  public async execute({ request }: SubmitInstructionCommand): Promise<Result<SubmitOutcome, SubmitInstructionError>> {
    const text = request.text.trim()
    if (text === '' || text.length > MAX_TEXT_LENGTH) return Err(new InvalidInstructionError())
    const result = await this.store.inSession(request, async (uow) => this.submit(uow, { ...request, text }))

    return result ?? Err(new SessionNotFoundError(request.sessionId))
  }

  private async submit(uow: SessionUnitOfWork, request: Request): Promise<Result<SubmitOutcome, SubmitInstructionError>> {
    const existing = await uow.findJob(request.idempotencyKey)
    if (existing !== null) return Ok(replayed(existing))
    const direct = parseDirect(request.text)
    if (direct.kind === 'undo') return this.undo(uow, request)
    if (direct.kind === 'unlock') return this.unlock(uow, { request, target: direct.target })
    const plan = new EditSession(uow.session).planJob('agent', request.expectedRevision)
    if (plan.isErr()) return Err(plan.unwrapErr())
    await uow.setClarification(null)
    const agent = { followUp: uow.session.pending, instruction: request.text }
    const jobId = await uow.enqueue({ ...plan.unwrap(), agent, dx: null, dy: null, idempotencyKey: request.idempotencyKey })

    return Ok({ created: true, jobId, kind: 'queued' })
  }

  private async undo(uow: SessionUnitOfWork, request: Request): Promise<Result<SubmitOutcome, SubmitInstructionError>> {
    const target = new EditSession(uow.session).undo(request.expectedRevision)
    if (target.isErr()) return Err(target.unwrapErr())
    const revision = target.unwrap()
    await uow.setClarification(null)
    await uow.moveHead(revision)
    const recorded = await uow.recordDirect({ idempotencyKey: request.idempotencyKey, instruction: request.text, reply: UNDONE_REPLY, result: { kind: 'undone', revision } })

    return Ok({ ...recorded, kind: 'undone', replayed: false, revision })
  }

  private async unlock(uow: SessionUnitOfWork, { request, target }: { request: Request, target: string | null }): Promise<Result<SubmitOutcome, SubmitInstructionError>> {
    const released = uow.session.locks.filter(({ label }) => target === null || isAllLabel(target) || labelsMatch(label, target))
    const result = { kind: 'unlocked' as const, labels: released.map(({ label }) => label), target }
    await uow.setClarification(null)
    await uow.releaseLocks(released.map(({ id }) => id))
    const recorded = await uow.recordDirect({ idempotencyKey: request.idempotencyKey, instruction: request.text, reply: unlockedReply(result), result })

    return Ok({ ...recorded, ...result, replayed: false })
  }
}
