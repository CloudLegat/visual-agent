import { Inject } from '@nestjs/common'
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs'
import { Err, Ok, type Result } from 'oxide.ts'

import type { EditRequest } from '@/modules/editing/application/commands/request-edit.command'
import type { EditingStorePort, QueuedJob, SessionUnitOfWork } from '@/modules/editing/application/ports/editing-store.port'
import type { JobPlanError } from '@/modules/editing/domain/edit-session'

import { RequestEditCommand } from '@/modules/editing/application/commands/request-edit.command'
import { InvalidMoveError } from '@/modules/editing/application/errors/invalid-move.error'
import { SessionNotFoundError } from '@/modules/editing/application/errors/session-not-found.error'
import { EDITING_STORE_PORT } from '@/modules/editing/application/ports/editing-store.port'
import { EditSession } from '@/modules/editing/domain/edit-session'
import { MoveOffset } from '@/modules/editing/domain/move-offset'

export type RequestEditError = InvalidMoveError | JobPlanError | SessionNotFoundError

function moveOffset(edit: EditRequest, frame: { height: number, width: number }): Result<MoveOffset | null, InvalidMoveError> {
  if (edit.operation !== 'move') return Ok(null)
  if ('direction' in edit) return Ok(MoveOffset.step(edit.direction, frame))

  return MoveOffset.create(edit)
}

@CommandHandler(RequestEditCommand)
export class RequestEditCommandHandler implements ICommandHandler<RequestEditCommand, Result<QueuedJob, RequestEditError>> {
  public constructor(@Inject(EDITING_STORE_PORT) private readonly store: EditingStorePort) {}

  public async execute({ request }: RequestEditCommand): Promise<Result<QueuedJob, RequestEditError>> {
    const { ownerId, sessionId } = request
    const result = await this.store.inSession({ ownerId, sessionId }, async (uow) => this.enqueue(uow, request))

    return result ?? Err(new SessionNotFoundError(sessionId))
  }

  private async enqueue(uow: SessionUnitOfWork, request: RequestEditCommand['request']): Promise<Result<QueuedJob, RequestEditError>> {
    const existing = await uow.findJob(request.idempotencyKey)
    if (existing !== null) return Ok({ created: false, jobId: existing.id, sessionId: request.sessionId })
    const plan = new EditSession(uow.session).planJob(request.edit.operation, request.expectedRevision)
    if (plan.isErr()) return Err(plan.unwrapErr())
    const offset = moveOffset(request.edit, uow.session.selection ?? { height: 0, width: 0 })
    if (offset.isErr()) return Err(offset.unwrapErr())
    const move = offset.unwrap()
    const jobId = await uow.enqueue({ ...plan.unwrap(), dx: move?.dx ?? null, dy: move?.dy ?? null, idempotencyKey: request.idempotencyKey })

    return Ok({ created: true, jobId, sessionId: request.sessionId })
  }
}
