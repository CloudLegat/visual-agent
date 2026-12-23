import { Inject } from '@nestjs/common'
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs'

import type { DeliveryLogPort } from '@/modules/editing/application/ports/delivery-log.port'

import { RecordDeliveryCommand } from '@/modules/editing/application/commands/record-delivery.command'
import { DELIVERY_LOG_PORT } from '@/modules/editing/application/ports/delivery-log.port'

@CommandHandler(RecordDeliveryCommand)
export class RecordDeliveryCommandHandler implements ICommandHandler<RecordDeliveryCommand, void> {
  public constructor(@Inject(DELIVERY_LOG_PORT) private readonly log: DeliveryLogPort) {}

  public async execute({ delivery }: RecordDeliveryCommand): Promise<void> {
    await this.log.record(delivery)
  }
}
