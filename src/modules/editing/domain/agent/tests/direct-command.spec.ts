import { describe, expect, it } from 'vitest'

import { parseDirect } from '../direct-command'

describe('parseDirect', () => {
  it('handles undo and unlock without the planner, everything else goes to the planner', () => {
    expect(parseDirect('Отмени, пожалуйста!')).toEqual({ kind: 'undo' })
    expect(parseDirect('разблокируй кота')).toEqual({ kind: 'unlock', target: 'кота' })
    expect(parseDirect('сними защиту со всех')).toEqual({ kind: 'unlock', target: null })
    expect(parseDirect('разблокируй всё')).toEqual({ kind: 'unlock', target: null })
    expect(parseDirect('отмени удаление кота и сдвинь вазу')).toEqual({ kind: 'planner' })
  })
})
