import { Injectable } from '@nestjs/common'

import { AgentRuntimeEnv } from './envs/agent-runtime.env'

@Injectable()
export class AgentRuntimeConfig {
  public readonly baseUrl: string

  public constructor(env: AgentRuntimeEnv) {
    this.baseUrl = env.AGENT_RUNTIME_URL.replace(/\/+$/, '')
  }
}
