import type { Result } from 'oxide.ts'

import type { MlRejectedError } from '@/modules/editing/application/errors/ml-rejected.error'
import type { MlUnavailableError } from '@/modules/editing/application/errors/ml-unavailable.error'
import type { PlanStep } from '@/modules/editing/domain/agent/plan-step'

export const AGENT_RUNTIME_PORT = Symbol('AGENT_RUNTIME_PORT')

interface RuntimeCall {
  deadline: number
}

export interface PlanCall extends RuntimeCall {
  workspace: { labels: string[], layout: boolean, removed: boolean } | null
  context: string | null
  image: Buffer
  text: string
}

export interface RenderCall extends RuntimeCall {
  image: Buffer | null
  lockedMask: Buffer | null
  step: PlanStep
}

export type AgentRuntimeError = MlRejectedError | MlUnavailableError

export interface AgentRuntimePort {
  studio(call: { deadline: number, payload: object }): Promise<Result<unknown, AgentRuntimeError>>
  plan(call: PlanCall): Promise<Result<unknown, AgentRuntimeError>>
  render(call: RenderCall): Promise<Result<unknown, AgentRuntimeError>>
}
