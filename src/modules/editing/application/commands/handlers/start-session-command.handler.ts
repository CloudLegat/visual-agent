import { Inject } from '@nestjs/common'
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs'
import { Err, Ok, type Result } from 'oxide.ts'

import type { EditingStorePort, StartedSession } from '@/modules/editing/application/ports/editing-store.port'

import { StartSessionCommand } from '@/modules/editing/application/commands/start-session.command'
import { ImageTooLargeError } from '@/modules/editing/application/errors/image-too-large.error'
import { InvalidInstructionError } from '@/modules/editing/application/errors/invalid-instruction.error'
import { InvalidOwnerError } from '@/modules/editing/application/errors/invalid-owner.error'
import { UnsupportedImageError } from '@/modules/editing/application/errors/unsupported-image.error'
import { EDITING_STORE_PORT } from '@/modules/editing/application/ports/editing-store.port'
import { MAX_TEXT_LENGTH } from '@/modules/editing/domain/agent/plan-step'
import { inspectImage } from '@/modules/editing/domain/image-format'
import { Owner } from '@/modules/editing/domain/owner'

export type StartSessionError = ImageTooLargeError | InvalidInstructionError | InvalidOwnerError | UnsupportedImageError

@CommandHandler(StartSessionCommand)
export class StartSessionCommandHandler implements ICommandHandler<StartSessionCommand, Result<StartedSession, StartSessionError>> {
  public constructor(@Inject(EDITING_STORE_PORT) private readonly store: EditingStorePort) {}

  public async execute({ request }: StartSessionCommand): Promise<Result<StartedSession, StartSessionError>> {
    const owner = Owner.parse(request.ownerId)
    if (owner.isErr()) return Err(owner.unwrapErr())
    const info = inspectImage(request.image)
    if (info.isErr()) return Err(info.unwrapErr())
    const image = { bytes: request.image, info: info.unwrap() }

    const notifyRoute = request.notifyRoute ?? null
    const initial = request.initial ?? { kind: 'segment' }
    if (initial.kind === 'agent' && (initial.instruction.trim() === '' || initial.instruction.length > MAX_TEXT_LENGTH)) return Err(new InvalidInstructionError())

    return Ok(await this.store.startSession({ idempotencyKey: request.idempotencyKey, image, initial, notifyRoute, ownerId: owner.unwrap().id }))
  }
}
