import { Injectable } from '@nestjs/common'

import type { AgentSettingsPort } from '@/modules/editing/application/ports/agent-settings.port'
import type { EditingSettingsPort } from '@/modules/editing/application/ports/editing-settings.port'

import { EditingEnv } from './envs/editing.env'

@Injectable()
export class EditingSettingsAdapter implements AgentSettingsPort, EditingSettingsPort {
  public readonly agentLeaseMs: number
  public readonly jobLeaseMs: number
  public readonly planTimeoutMs: number
  public readonly renderTimeoutMs: number
  public readonly jobMaxAttempts: number
  public readonly stuckJobMs: number
  public readonly turnBudgetMs: number

  public constructor(env: EditingEnv) {
    this.agentLeaseMs = env.AGENT_LEASE_MS
    this.jobLeaseMs = env.JOB_LEASE_MS
    this.planTimeoutMs = env.AGENT_PLAN_TIMEOUT_MS
    this.renderTimeoutMs = env.AGENT_RENDER_TIMEOUT_MS
    this.turnBudgetMs = env.AGENT_TURN_BUDGET_MS
    this.jobMaxAttempts = env.JOB_MAX_ATTEMPTS
    this.stuckJobMs = env.JOB_STUCK_MS
  }
}
