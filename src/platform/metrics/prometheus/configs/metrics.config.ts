import { Injectable } from '@nestjs/common'

import { MetricsEnv } from './envs/metrics.env'

@Injectable()
export class MetricsConfig {
  public readonly port: number

  public constructor(metricsEnv: MetricsEnv) {
    this.port = metricsEnv.METRICS_PORT
  }
}
