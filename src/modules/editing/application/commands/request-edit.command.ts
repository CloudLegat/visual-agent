import type { MoveDirection } from '@/modules/editing/domain/move-offset'

export type EditRequest =
  | { direction: MoveDirection, operation: 'move' }
  | { dx: number, dy: number, operation: 'move' }
  | { operation: 'remove' }
  | { operation: 'segment' }

export class RequestEditCommand {
  public constructor(
    public readonly request: {
      edit: EditRequest
      expectedRevision?: number | undefined
      idempotencyKey: string
      ownerId: string
      sessionId: string
    },
  ) {}
}
