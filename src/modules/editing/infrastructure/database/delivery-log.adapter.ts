import type { DataSource } from 'typeorm'

import { Injectable } from '@nestjs/common'

import type { DeliveryLogPort, DeliveryOutcome } from '@/modules/editing/application/ports/delivery-log.port'

import { DatabaseModule } from '@/platform/database/database.module'

@Injectable()
export class DeliveryLogAdapter implements DeliveryLogPort {
  public constructor(@DatabaseModule.InjectDataSource() private readonly dataSource: DataSource) {}

  public async isRecorded(eventId: string): Promise<boolean> {
    const rows = await this.dataSource.query<unknown[]>('SELECT 1 FROM main.telegram_deliveries WHERE event_id = $1', [eventId])

    return rows.length > 0
  }

  public async record({ eventId, jobId, outcome }: { eventId: string, jobId: string, outcome: DeliveryOutcome }): Promise<void> {
    await this.dataSource.query(
      'INSERT INTO main.telegram_deliveries (event_id, job_id, outcome) VALUES ($1, $2, $3) ON CONFLICT (event_id) DO NOTHING',
      [eventId, jobId, outcome],
    )
  }
}
