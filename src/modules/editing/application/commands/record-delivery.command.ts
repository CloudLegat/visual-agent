import type { DeliveryOutcome } from '@/modules/editing/application/ports/delivery-log.port'

export class RecordDeliveryCommand {
  public constructor(public readonly delivery: { eventId: string, jobId: string, outcome: DeliveryOutcome }) {}
}
