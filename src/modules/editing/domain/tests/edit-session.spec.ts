import { describe, expect, it } from 'vitest'

import { EditSession, type EditSessionState } from '@/modules/editing/domain/edit-session'
import { JobInProgressError } from '@/modules/editing/domain/errors/job-in-progress.error'
import { LockedSessionError } from '@/modules/editing/domain/errors/locked-session.error'
import { LockedUndoError } from '@/modules/editing/domain/errors/locked-undo.error'
import { NothingToUndoError } from '@/modules/editing/domain/errors/nothing-to-undo.error'
import { SelectionRequiredError } from '@/modules/editing/domain/errors/selection-required.error'
import { StaleRevisionError } from '@/modules/editing/domain/errors/stale-revision.error'
import { JobRetryPolicy } from '@/modules/editing/domain/job-retry-policy'
import { MoveOffset } from '@/modules/editing/domain/move-offset'

const state: EditSessionState = {
  activeJobId: null,
  focus: null,
  headParent: 1,
  headRevision: 2,
  id: 'session',
  locks: [],
  notifyRoute: null,
  ownerId: 'telegram:1',
  pending: null,
  selection: { height: 683, id: 'selection', width: 1024 },
  version: 4,
}

describe('EditSession', () => {
  it('plans an edit from the current head and its selection', () => {
    expect(new EditSession(state).planJob('remove', 2).unwrap()).toEqual({ baseRevision: 2, baseVersion: 4, operation: 'remove', selectionId: 'selection' })
  })

  it('rejects a button pressed on an older revision', () => {
    expect(new EditSession(state).planJob('move', 1).unwrapErr()).toBeInstanceOf(StaleRevisionError)
    expect(new EditSession(state).undo(3).unwrapErr()).toBeInstanceOf(StaleRevisionError)
  })

  it('refuses lock-blind button edits while anything is locked, but still allows selection and agent turns', () => {
    const locked = new EditSession({ ...state, locks: [{ anchorRevision: 1, id: 'lock', label: 'кот' }] })
    expect(locked.planJob('remove', 2).unwrapErr()).toBeInstanceOf(LockedSessionError)
    expect(locked.planJob('move', 2).unwrapErr()).toBeInstanceOf(LockedSessionError)
    expect(locked.planJob('segment', 2).isOk()).toBe(true)
    expect(locked.planJob('agent', 2).isOk()).toBe(true)
  })

  it('refuses an undo that would leave a lock mask on a different image', () => {
    const lockedHere = new EditSession({ ...state, locks: [{ anchorRevision: 2, id: 'lock', label: 'кот' }] })
    expect(lockedHere.undo().unwrapErr()).toBeInstanceOf(LockedUndoError)
    expect(new EditSession({ ...state, locks: [{ anchorRevision: 1, id: 'lock', label: 'кот' }] }).undo().unwrap()).toBe(1)
  })

  it('allows one active job per session', () => {
    expect(new EditSession({ ...state, activeJobId: 'job' }).planJob('segment').unwrapErr()).toBeInstanceOf(JobInProgressError)
  })

  it('requires a selection for remove and move but not for segment', () => {
    const unselected = new EditSession({ ...state, selection: null })

    expect(unselected.planJob('remove').unwrapErr()).toBeInstanceOf(SelectionRequiredError)
    expect(unselected.planJob('segment').unwrap().selectionId).toBeNull()
  })

  it('undoes to the parent revision and stops at the upload', () => {
    expect(new EditSession(state).undo(2).unwrap()).toBe(1)
    expect(new EditSession({ ...state, headParent: null, headRevision: 1 }).undo().unwrapErr()).toBeInstanceOf(NothingToUndoError)
  })
})

describe('MoveOffset', () => {
  it('steps by a tenth of the working frame, bounded by the ML contract', () => {
    expect(MoveOffset.step('left', { height: 683, width: 1024 })).toMatchObject({ dx: -102, dy: 0 })
    expect(MoveOffset.step('down', { height: 683, width: 1024 })).toMatchObject({ dx: 0, dy: 68 })
    expect(MoveOffset.create({ dx: 1025, dy: 0 }).isErr()).toBe(true)
    expect(MoveOffset.create({ dx: 0, dy: 0 }).isErr()).toBe(true)
  })
})

describe('JobRetryPolicy', () => {
  it('backs off and fails after the last attempt', () => {
    const policy = new JobRetryPolicy(3)

    expect(policy.afterFailure(1)).toEqual({ delayMs: 5_000, kind: 'retry' })
    expect(policy.afterFailure(2)).toEqual({ delayMs: 15_000, kind: 'retry' })
    expect(policy.afterFailure(3)).toEqual({ kind: 'fail' })
  })
})
