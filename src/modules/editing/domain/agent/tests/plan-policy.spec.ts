import { describe, expect, it } from 'vitest'

import { validatePlan } from '../plan-policy'

const box = [100, 100, 400, 400] as const

describe('validatePlan', () => {
  it('accepts a targeted plan with a box', () => {
    expect(validatePlan([{ box, dx: 30, dy: 0, target: 'кот', tool: 'move' }], { instruction: 'сдвинь кота', lockLabels: [] }).isOk()).toBe(true)
  })

  it('rejects targeted steps without a box and planner unlocks or undos the user did not ask for', () => {
    expect(validatePlan([{ target: 'кот', tool: 'remove' }], { instruction: 'убери кота', lockLabels: [] }).unwrapErr().violation).toBe('missing_target')
    expect(validatePlan([{ target: 'кот', tool: 'unlock' }], { instruction: 'убери кота', lockLabels: ['кот'] }).unwrapErr().violation).toBe('unlock_not_requested')
    expect(validatePlan([{ tool: 'undo' }], { instruction: 'сделай ярче', lockLabels: [] }).unwrapErr().violation).toBe('undo_not_requested')
  })

  it('refuses hidden generation and edits of locked objects, the latter without repair', () => {
    expect(validatePlan([{ box, prompt: 'a dog', target: 'кот', tool: 'replace' }], { instruction: 'сделай лучше', lockLabels: [] }).unwrapErr().violation).toBe('hidden_generation')
    const locked = validatePlan([{ box, target: 'кота', tool: 'remove' }], { instruction: 'убери кота', lockLabels: ['кот'] }).unwrapErr()
    expect([locked.violation, locked.repairable]).toEqual(['locked_target', false])
  })
})
