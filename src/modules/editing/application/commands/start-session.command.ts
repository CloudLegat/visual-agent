import type { InitialAction } from '@/modules/editing/application/ports/editing-store.port'
import type { NotificationRoute } from '@/modules/editing/domain/notification-route'

export class StartSessionCommand {
  public constructor(
    public readonly request: { idempotencyKey: string, image: Buffer, initial?: InitialAction | undefined, notifyRoute?: NotificationRoute | undefined, ownerId: string },
  ) {}
}
