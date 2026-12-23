import { setImmediate } from 'node:timers/promises'

import { Inject, Injectable } from '@nestjs/common'
import { Err, Ok, type Result } from 'oxide.ts'

import type { AgentRuntimeError, AgentRuntimePort } from '@/modules/editing/application/ports/agent-runtime.port'
import type { AgentSettingsPort } from '@/modules/editing/application/ports/agent-settings.port'
import type { AgentJobInput, AgentTurnRecord, StoredLock } from '@/modules/editing/application/ports/editing-store.port'
import type { ImageCodecPort } from '@/modules/editing/application/ports/image-codec.port'
import type { PlanStep } from '@/modules/editing/domain/agent/plan-step'

import { MlUnavailableError } from '@/modules/editing/application/errors/ml-unavailable.error'
import { AGENT_RUNTIME_PORT } from '@/modules/editing/application/ports/agent-runtime.port'
import { AGENT_SETTINGS_PORT } from '@/modules/editing/application/ports/agent-settings.port'
import { IMAGE_CODEC_PORT } from '@/modules/editing/application/ports/image-codec.port'
import { parseDirect } from '@/modules/editing/domain/agent/direct-command'
import { type PlanRejectedError, validatePlan } from '@/modules/editing/domain/agent/plan-policy'
import { MAX_TEXT_LENGTH } from '@/modules/editing/domain/agent/plan-step'
import { downscale, flattenAlpha, maskArea, maskOf, maskToRaster, resizeMask, workingSize } from '@/modules/editing/domain/agent/raster'
import { judgeRender } from '@/modules/editing/domain/agent/render-check'

import { MlRejectedError } from '../errors/ml-rejected.error'
import { LIBRARY_PORT, type LibraryPort } from '../ports/library.port'
import { refusalReply, type TurnRefusal } from './agent-reply'
import { planResponseSchema, type PlanResponse, type StudioCommand, renderResponseSchema } from './runtime-contract'
import { StudioTurn } from './studio-turn'
import { stages } from './trace'
import { type ActiveLock, TurnState, type Working } from './turn-state'

type Stop = AgentTurnRecord | MlUnavailableError
type PlannerVerdict = { kind: 'invalid', violation: string } | { kind: 'steps', steps: PlanStep[] }

interface TurnContext {
  deadline: number
  input: AgentJobInput
  retries: number
  state: TurnState
}

export function refusal(code: TurnRefusal, detail: { step?: PlanStep | null, turn?: object }): AgentTurnRecord {
  return { errorCode: code, outcome: 'refused', reply: refusalReply(code, detail.step ?? null), turn: { ...detail.turn, refusal: code } }
}

function runtimeStop(error: AgentRuntimeError, step: PlanStep | null): Stop {
  if (error instanceof MlUnavailableError) return error

  return refusal(error.reason === 'timeout' ? 'timeout' : 'runtime_rejected', { step, turn: { detail: error.message } })
}

function plannerText({ followUp, instruction }: AgentJobInput): string {
  const text = followUp === null ? instruction : `${followUp.instruction}\n${instruction}`

  return text.slice(0, MAX_TEXT_LENGTH)
}

function contextLines({ input, state }: TurnContext): (string | null)[] {
  return [
    state.lockLabels.length === 0 ? null : `Закреплённые объекты (их нельзя менять): ${state.lockLabels.join(', ')}`,
    state.focus === null ? null : `Последний объект, с которым работали: ${state.focus}`,
    input.followUp === null ? null : `Пользователю был задан уточняющий вопрос: ${input.followUp.question}`,
  ]
}

function plannerContext(context: TurnContext, note: string | null): string | null {
  const lines = [...contextLines(context), note].filter((line) => line !== null)

  return lines.length === 0 ? null : lines.join('\n').slice(0, MAX_TEXT_LENGTH)
}

const UNDONE: Omit<AgentTurnRecord, 'turn'> = { outcome: 'undone', reply: '↩️ Вернул предыдущую версию.' }

async function performAll(steps: PlanStep[], perform: (step: PlanStep) => Promise<Result<void, Stop>>): Promise<Result<void, Stop>> {
  for (const step of steps) {
    const performed = await perform(step)
    if (performed.isErr()) return performed
  }

  return Ok(undefined)
}

function stopResult(stop: Stop): Result<AgentTurnRecord, MlUnavailableError> {
  return stop instanceof MlUnavailableError ? Err(stop) : Ok(stop)
}

@Injectable()
export class AgentTurnRunner {
  public constructor(
    @Inject(LIBRARY_PORT) private readonly library: LibraryPort,
    @Inject(AGENT_RUNTIME_PORT) private readonly runtime: AgentRuntimePort,
    @Inject(IMAGE_CODEC_PORT) private readonly codec: ImageCodecPort,
    @Inject(AGENT_SETTINGS_PORT) private readonly settings: AgentSettingsPort,
  ) { }

  public async run(input: AgentJobInput & { image: Buffer }): Promise<Result<AgentTurnRecord, MlUnavailableError>> {
    await setImmediate()
    const working = this.normalize(input.image)
    await setImmediate()
    if (working === null) return Ok(refusal('unsupported_image', {}))
    const state = new TurnState(working, { focus: input.focus, locks: this.activeLocks(input.locks, working) })
    const context = { deadline: Date.now() + this.settings.turnBudgetMs, input, retries: input.followUp === null ? 1 : 0, state }
    const calls: object[] = []
    const result = await stages.run(calls, async () => this.turn(context))
    const outcome = result.isOk() ? Ok(result.unwrap()) : stopResult(result.unwrapErr())

    return outcome.map(value => ({ ...value, turn: { ...value.turn, calls, promptVersion: '1.0', resultCacheHits: 0 } }))
  }

  private async studio(context: TurnContext, command: StudioCommand): Promise<Result<PlannerVerdict, Stop>> {
    const { deadline, input, state } = context
    const studio = new StudioTurn({ command, deadline, input, working: state.image }, { codec: this.codec, library: this.library, normalize: bytes => this.normalize(bytes), runtime: this.runtime })
    try {
      return Err(await studio.run())
    } catch (error) {
      if (error instanceof MlRejectedError || error instanceof MlUnavailableError) return Err(runtimeStop(error, null))
      throw error
    }
  }

  private async turn(context: TurnContext): Promise<Result<AgentTurnRecord, Stop>> {
    const direct = context.input.followUp === null ? parseDirect(context.input.instruction) : { kind: 'planner' as const }
    if (direct.kind === 'undo') return Ok({ ...UNDONE, turn: { source: 'direct' } })
    if (direct.kind === 'unlock') return this.execute(context, { source: 'direct', steps: [{ target: direct.target ?? 'все', tool: 'unlock' }] })
    const steps = await this.plan(context)

    return steps.isErr() ? Err(steps.unwrapErr()) : this.execute(context, { source: 'planner', steps: steps.unwrap() })
  }

  private async plan(context: TurnContext): Promise<Result<PlanStep[], Stop>> {
    const first = await this.askPlanner(context, null)
    if (first.isErr() || first.unwrap().kind === 'steps' || context.retries === 0) return this.planned(first)
    context.retries -= 1
    const verdict = first.unwrap()
    const note = verdict.kind === 'invalid' ? `Предыдущий план отклонён проверкой (${verdict.violation}). Верни корректный план по тем же правилам.` : null

    return this.planned(await this.askPlanner(context, note))
  }

  private planned(verdict: Result<PlannerVerdict, Stop>): Result<PlanStep[], Stop> {
    return verdict.andThen((value) => value.kind === 'steps' ? Ok(value.steps) : Err(refusal('plan_invalid', { turn: { violation: value.violation } })))
  }

  private async workspace({ input }: TurnContext): Promise<{ labels: string[], layout: boolean, removed: boolean } | null> {
    if (input.locks.length > 0) return null
    const layers = await this.library.layers(input.project)

    return { labels: await this.library.labels(input.project.owner), layout: layers?.fields != null, removed: layers?.selection != null }
  }

  private async askPlanner(context: TurnContext, note: string | null): Promise<Result<PlannerVerdict, Stop>> {
    const deadline = Math.min(context.deadline, Date.now() + this.settings.planTimeoutMs)
    const call = { context: plannerContext(context, note), deadline, image: context.state.image.png, text: plannerText(context.input), workspace: await this.workspace(context) }
    const body = await this.runtime.plan(call)
    if (body.isErr()) return Err(runtimeStop(body.unwrapErr(), null))
    const parsed = planResponseSchema.safeParse(body.unwrap())
    if (!parsed.success) return Ok({ kind: 'invalid', violation: 'schema' })

    if (parsed.data.studio !== undefined) return this.studio(context, parsed.data.studio)

    return this.interpret(context, parsed.data)
  }

  private interpret(context: TurnContext, plan: PlanResponse): Result<PlannerVerdict, Stop> {
    if (plan.answer !== undefined) return Err({ outcome: 'answered', reply: `💬 ${plan.answer}`, turn: { source: 'planner' } })
    if (plan.clarification !== undefined) return Err(this.clarify(context, plan.clarification))
    const valid = validatePlan(plan.steps, { instruction: plannerText(context.input), lockLabels: context.state.lockLabels })
    if (valid.isOk()) return Ok({ kind: 'steps', steps: valid.unwrap() })

    return this.rejected(valid.unwrapErr(), plan.steps)
  }

  private rejected(error: PlanRejectedError, steps: PlanStep[]): Result<PlannerVerdict, Stop> {
    if (error.repairable) return Ok({ kind: 'invalid', violation: error.violation })

    return Err(refusal(error.violation, { step: error.step, turn: { plan: steps } }))
  }

  private clarify(context: TurnContext, question: string): AgentTurnRecord {
    if (context.retries === 0) return refusal('unclear', { turn: { clarification: question } })

    return { clarification: { instruction: plannerText(context.input), question }, outcome: 'clarify', reply: `❓ ${question}`, turn: { source: 'planner' } }
  }

  private async execute(context: TurnContext, plan: { source: string, steps: PlanStep[] }): Promise<Result<AgentTurnRecord, Stop>> {
    if (plan.steps.some(({ tool }) => tool === 'undo')) return Ok({ ...UNDONE, turn: plan })
    const performed = await performAll(plan.steps, async (step) => this.perform(context, step))

    return performed.map(() => context.state.record(this.codec, plan))
  }

  private async perform(context: TurnContext, step: PlanStep): Promise<Result<void, Stop>> {
    if (step.tool !== 'unlock') return this.render(context, step)
    context.state.unlock(step)

    return Ok(undefined)
  }

  private async render(context: TurnContext, original: PlanStep): Promise<Result<void, Stop>> {
    const { state } = context
    if (Date.now() >= context.deadline) return Err(refusal('timeout', { step: original }))
    const step = state.adjust(original)
    const locked = state.lockedMask()
    const lockedMask = locked === null || maskArea(locked) === 0 ? null : this.codec.encodePng(maskToRaster(locked), { gray: true })
    const deadline = Math.min(context.deadline, Date.now() + this.settings.renderTimeoutMs)
    const body = await this.runtime.render({ deadline, image: state.image.png, lockedMask, step })
    if (body.isErr()) return Err(runtimeStop(body.unwrapErr(), step))
    await setImmediate()

    return this.verify(context, { body: body.unwrap(), step })
  }

  private verify(context: TurnContext, { body, step }: { body: unknown, step: PlanStep }): Result<void, Stop> {
    const parsed = renderResponseSchema.safeParse(body)
    const image = parsed.success ? Buffer.from(parsed.data.image_base64, 'base64') : Buffer.alloc(0)
    const after = this.codec.decode(image)
    if (!parsed.success || after.isErr()) return Err(refusal('invalid_output', { step }))
    const working = { png: image, raster: after.unwrap() }
    const mask = this.mask(parsed.data.mask_base64, working)
    const { state } = context
    const fault = judgeRender({ after: working.raster, before: state.image.raster, locked: state.lockedMask(), mask, step, verified: parsed.data.verified })
    if (fault !== null) return Err(refusal(fault, { step, turn: { reason: parsed.data.reason ?? null } }))
    state.accept(step, { mask, working })

    return Ok(undefined)
  }

  private mask(encoded: string | undefined, working: Working): ReturnType<typeof maskOf> | null {
    if (encoded === undefined) return null
    const decoded = this.codec.decode(Buffer.from(encoded, 'base64'))

    return decoded.isErr() ? null : resizeMask(maskOf(decoded.unwrap()), working.raster)
  }

  private normalize(bytes: Buffer): Working | null {
    const decoded = this.codec.decode(bytes)
    if (decoded.isErr()) return null
    const raster = downscale(flattenAlpha(decoded.unwrap()), workingSize(decoded.unwrap()))

    return { png: this.codec.encodePng(raster, { gray: false }), raster }
  }

  private activeLocks(locks: StoredLock[], working: Working): ActiveLock[] {
    return locks.map(({ id, label, mask }) => {
      const decoded = this.codec.decode(mask)
      if (decoded.isErr()) throw new Error(`Lock ${id} has an unreadable mask`)

      return { id, label, mask: resizeMask(maskOf(decoded.unwrap()), working.raster) }
    })
  }
}
