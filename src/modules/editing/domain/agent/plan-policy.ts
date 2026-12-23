import { Err, Ok, type Result } from 'oxide.ts'

import { MoveOffset } from '@/modules/editing/domain/move-offset'

import { hasGenerationIntent, hasUndoIntent, hasUnlockIntent } from './intent'
import { labelsMatch } from './lock-label'
import { MAX_PLAN_STEPS, type PlanStep, TARGETED_TOOLS } from './plan-step'

export type PlanViolation =
  | 'empty'
  | 'generate_locked'
  | 'hidden_generation'
  | 'invalid_move'
  | 'locked_target'
  | 'missing_prompt'
  | 'missing_target'
  | 'too_many_steps'
  | 'undo_mixed'
  | 'undo_not_requested'
  | 'unlock_not_requested'

const FINAL_VIOLATIONS: ReadonlySet<PlanViolation> = new Set(['generate_locked', 'locked_target'])

export class PlanRejectedError extends Error {
  public constructor(public readonly violation: PlanViolation, public readonly step: PlanStep | null) {
    super(`Plan rejected: ${violation}`)
    this.name = 'PlanRejectedError'
  }

  public get repairable(): boolean {
    return !FINAL_VIOLATIONS.has(this.violation)
  }
}

export interface PlanContext {
  instruction: string
  namedReference?: boolean
  lockLabels: readonly string[]
}

interface StepCheck {
  applies: (step: PlanStep, context: PlanContext & { stepCount: number }) => boolean
  violation: PlanViolation
}

const filled = (value: string | undefined): boolean => value !== undefined && value.trim() !== ''
const moving = new Set(['move', 'remove', 'replace'])

function requestedGeneration(context: PlanContext): boolean {
  if (hasGenerationIntent(context.instruction)) return true

  return context.namedReference === true && /^(?:(?:please|пожалуйста)[, ]+)?(?:put|place|depict|render|show|illustrate|помести(?:те)?|изобрази(?:те)?|перенеси(?:те)?|покажи(?:те)?)\s+\S+\s+\S+/iu.test(context.instruction.trim())
}

const stepChecks: StepCheck[] = [
  { applies: (step) => TARGETED_TOOLS.has(step.tool) && (!filled(step.target) || step.box === undefined), violation: 'missing_target' },
  { applies: (step) => step.tool === 'unlock' && !filled(step.target), violation: 'missing_target' },
  { applies: (step) => (step.tool === 'replace' || step.tool === 'generate') && !filled(step.prompt), violation: 'missing_prompt' },
  { applies: (step) => step.tool === 'move' && MoveOffset.create({ dx: step.dx ?? 0, dy: step.dy ?? 0 }).isErr(), violation: 'invalid_move' },
  { applies: (step, context) => step.tool === 'undo' && context.stepCount > 1, violation: 'undo_mixed' },
  { applies: (step, context) => step.tool === 'undo' && !hasUndoIntent(context.instruction), violation: 'undo_not_requested' },
  { applies: (step, context) => step.tool === 'unlock' && !hasUnlockIntent(context.instruction), violation: 'unlock_not_requested' },
  {
    applies: (step, context) => (step.tool === 'replace' || step.tool === 'generate') && !requestedGeneration(context),
    violation: 'hidden_generation',
  },
  { applies: (step, context) => step.tool === 'generate' && context.lockLabels.length > 0, violation: 'generate_locked' },
  {
    applies: (step, context) => moving.has(step.tool) && context.lockLabels.some((label) => labelsMatch(label, step.target ?? '')),
    violation: 'locked_target',
  },
]

function stepViolation(step: PlanStep, context: PlanContext & { stepCount: number }): PlanRejectedError | undefined {
  const failed = stepChecks.find((check) => check.applies(step, context))

  return failed === undefined ? undefined : new PlanRejectedError(failed.violation, step)
}

export function validatePlan(steps: readonly PlanStep[], context: PlanContext): Result<PlanStep[], PlanRejectedError> {
  if (steps.length === 0) return Err(new PlanRejectedError('empty', null))
  if (steps.length > MAX_PLAN_STEPS) return Err(new PlanRejectedError('too_many_steps', null))
  const violations = steps.map((step) => stepViolation(step, { ...context, stepCount: steps.length })).filter((error) => error !== undefined)
  const final = violations.find((error) => !error.repairable)
  const first = final ?? violations[0]

  return first === undefined ? Ok([...steps]) : Err(first)
}
