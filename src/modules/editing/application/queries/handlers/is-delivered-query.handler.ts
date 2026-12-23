import { Inject } from '@nestjs/common'
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs'

import type { DeliveryLogPort } from '@/modules/editing/application/ports/delivery-log.port'

import { DELIVERY_LOG_PORT } from '@/modules/editing/application/ports/delivery-log.port'
import { IsDeliveredQuery } from '@/modules/editing/application/queries/is-delivered.query'

@QueryHandler(IsDeliveredQuery)
export class IsDeliveredQueryHandler implements IQueryHandler<IsDeliveredQuery, boolean> {
  public constructor(@Inject(DELIVERY_LOG_PORT) private readonly log: DeliveryLogPort) {}

  public async execute({ eventId }: IsDeliveredQuery): Promise<boolean> {
    return this.log.isRecorded(eventId)
  }
}
