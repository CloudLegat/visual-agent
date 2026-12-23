import { setTimeout } from 'node:timers/promises'

import { Inject, Injectable } from '@nestjs/common'
import { Err, Ok, type Result } from 'oxide.ts'
import { z } from 'zod'

import type { AgentRuntimeError, AgentRuntimePort, PlanCall, RenderCall } from '@/modules/editing/application/ports/agent-runtime.port'
import type { EditingMetricsPort } from '@/modules/editing/application/ports/editing-metrics.port'
import type { PlanStep } from '@/modules/editing/domain/agent/plan-step'

import { recordCall } from '@/modules/editing/application/agent/trace'
import { MlRejectedError } from '@/modules/editing/application/errors/ml-rejected.error'
import { MlUnavailableError } from '@/modules/editing/application/errors/ml-unavailable.error'
import { EDITING_METRICS_PORT } from '@/modules/editing/application/ports/editing-metrics.port'

import { AgentRuntimeConfig } from './agent-runtime.config'

const BUSY_RETRIES = 3
const MAX_RETRY_AFTER_MS = 5000
const errorSchema = z.object({ detail: z.string() })

interface Exchange {
  attempt: number
  deadline: number
  path: string
  payload: object
}

function wireStep(step: PlanStep): object {
  return Object.fromEntries(Object.entries(step).filter(([, value]) => value !== undefined))
}

function optional(key: string, value: Buffer | string | null): object {
  if (value === null) return {}

  return { [key]: typeof value === 'string' ? value : value.toString('base64') }
}

function transportError(error: unknown): AgentRuntimeError {
  if (error instanceof Error && error.name === 'TimeoutError') return new MlRejectedError('timeout', 'The agent runtime did not answer before the deadline')

  return new MlUnavailableError('unreachable', error instanceof Error ? error.message : String(error))
}

function retryAfterMs(response: Response): number {
  const seconds = Number(response.headers.get('retry-after') ?? '2')

  return Math.min(MAX_RETRY_AFTER_MS, Number.isFinite(seconds) ? seconds * 1000 : 2000)
}

function statusError(status: number, detail: string): AgentRuntimeError {
  if (status >= 500 || status === 408 || status === 429) return new MlUnavailableError(`http_${String(status)}`, detail)

  return new MlRejectedError(status === 413 ? 'too_large' : 'rejected', detail)
}

function parseJson(text: string): Result<unknown, AgentRuntimeError> {
  try {
    return Ok(JSON.parse(text) as unknown)
  } catch {
    return Err(new MlRejectedError('invalid_output', 'The agent runtime returned a body that is not JSON'))
  }
}

@Injectable()
export class HttpAgentRuntimeAdapter implements AgentRuntimePort {
  public constructor(
    private readonly config: AgentRuntimeConfig,
    @Inject(EDITING_METRICS_PORT) private readonly metrics: EditingMetricsPort,
  ) { }

  public studio(call: { deadline: number, payload: object }): Promise<Result<unknown, AgentRuntimeError>> {
    return this.timed({ ...call, attempt: 0, path: '/v1/studio' })
  }

  public async plan(call: PlanCall): Promise<Result<unknown, AgentRuntimeError>> {
    const payload = { text: call.text, workspace: call.workspace, ...optional('image_base64', call.image), ...optional('context', call.context) }

    return this.timed({ attempt: 0, deadline: call.deadline, path: '/v1/plan', payload })
  }

  public async render(call: RenderCall): Promise<Result<unknown, AgentRuntimeError>> {
    const payload = { step: wireStep(call.step), ...optional('image_base64', call.image), ...optional('locked_mask_base64', call.lockedMask) }

    return this.timed({ attempt: 0, deadline: call.deadline, path: '/v1/render', payload })
  }

  private async timed(exchange: Exchange): Promise<Result<unknown, AgentRuntimeError>> {
    const finish = this.metrics.startMlTimer()
    const result = await this.exchange(exchange)
    recordCall(exchange.path, result.isOk() ? result.unwrap() : null)
    finish(result.isOk() ? 'ok' : result.unwrapErr() instanceof MlRejectedError ? 'rejected' : 'unavailable')

    return result
  }

  private async exchange(exchange: Exchange): Promise<Result<unknown, AgentRuntimeError>> {
    const remaining = exchange.deadline - Date.now()
    if (remaining <= 0) return Err(new MlRejectedError('timeout', 'The turn deadline passed before the runtime call'))
    const signal = AbortSignal.timeout(remaining)
    const response = await fetch(`${this.config.baseUrl}${exchange.path}`, {
      body: JSON.stringify(exchange.payload), headers: { 'Content-Type': 'application/json' }, method: 'POST', redirect: 'error', signal,
    }).catch(transportError)
    if (!(response instanceof Response)) return Err(response)
    if (response.ok) return this.body(response)

    return this.failure(exchange, response)
  }

  private async body(response: Response): Promise<Result<unknown, AgentRuntimeError>> {
    const text = await response.text().catch(transportError)

    return typeof text === 'string' ? parseJson(text) : Err(text)
  }

  private async failure(exchange: Exchange, response: Response): Promise<Result<unknown, AgentRuntimeError>> {
    const body: unknown = await response.json().catch(() => ({}))
    const detail = errorSchema.safeParse(body).data?.detail ?? response.statusText
    const wait = retryAfterMs(response)
    const busy = response.status === 503 && /busy/i.test(detail) && exchange.attempt < BUSY_RETRIES
    if (!busy || Date.now() + wait >= exchange.deadline) return Err(statusError(response.status, detail))
    await setTimeout(wait)

    return this.exchange({ ...exchange, attempt: exchange.attempt + 1 })
  }
}
