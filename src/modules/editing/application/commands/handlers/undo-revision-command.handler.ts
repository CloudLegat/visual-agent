import { Inject } from '@nestjs/common'
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs'
import { Err, Ok, type Result } from 'oxide.ts'

import type { EditingStorePort } from '@/modules/editing/application/ports/editing-store.port'
import type { UndoError } from '@/modules/editing/domain/edit-session'

import { UndoRevisionCommand } from '@/modules/editing/application/commands/undo-revision.command'
import { SessionNotFoundError } from '@/modules/editing/application/errors/session-not-found.error'
import { EDITING_STORE_PORT } from '@/modules/editing/application/ports/editing-store.port'
import { EditSession } from '@/modules/editing/domain/edit-session'

export type UndoRevisionError = SessionNotFoundError | UndoError

@CommandHandler(UndoRevisionCommand)
export class UndoRevisionCommandHandler implements ICommandHandler<UndoRevisionCommand, Result<number, UndoRevisionError>> {
  public constructor(@Inject(EDITING_STORE_PORT) private readonly store: EditingStorePort) {}

  public async execute({ request }: UndoRevisionCommand): Promise<Result<number, UndoRevisionError>> {
    const { expectedRevision, ownerId, sessionId } = request
    const result = await this.store.inSession({ ownerId, sessionId }, async (uow) => {
      const target = new EditSession(uow.session).undo(expectedRevision)
      if (target.isErr()) return Err(target.unwrapErr())
      await uow.moveHead(target.unwrap())

      return Ok(target.unwrap())
    })

    return result ?? Err(new SessionNotFoundError(sessionId))
  }
}
