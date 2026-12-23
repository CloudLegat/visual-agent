import { Injectable } from '@nestjs/common'

import { MlEnv } from './envs/editing.env'

@Injectable()
export class MlConfig {
  public readonly baseUrl: string
  public readonly timeoutMs: number

  public constructor(env: MlEnv) {
    this.baseUrl = env.ML_BASE_URL.replace(/\/+$/, '')
    this.timeoutMs = env.ML_TIMEOUT_MS
  }
}
