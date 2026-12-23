import { Inject } from '@nestjs/common'
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs'

import type { HealthReport, SystemHealthPort } from '@/modules/editing/application/ports/system-health.port'

import { SYSTEM_HEALTH_PORT } from '@/modules/editing/application/ports/system-health.port'
import { CheckHealthQuery } from '@/modules/editing/application/queries/check-health.query'

@QueryHandler(CheckHealthQuery)
export class CheckHealthQueryHandler implements IQueryHandler<CheckHealthQuery, HealthReport> {
  public constructor(@Inject(SYSTEM_HEALTH_PORT) private readonly health: SystemHealthPort) {}

  public async execute({ probeTimeoutMs }: CheckHealthQuery): Promise<HealthReport> {
    return this.health.check(probeTimeoutMs)
  }
}
