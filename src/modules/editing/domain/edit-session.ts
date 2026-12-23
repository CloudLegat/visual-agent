import { Err, Ok, type Result } from 'oxide.ts'

import type { NotificationRoute } from './notification-route'

import { JobInProgressError } from './errors/job-in-progress.error'
import { LockedSessionError } from './errors/locked-session.error'
import { LockedUndoError } from './errors/locked-undo.error'
import { NothingToUndoError } from './errors/nothing-to-undo.error'
import { SelectionRequiredError } from './errors/selection-required.error'
import { StaleRevisionError } from './errors/stale-revision.error'

export type EditOperation = 'agent' | 'move' | 'remove' | 'segment'

export interface PendingClarification {
  instruction: string
  question: string
}

export interface SessionLock {
  anchorRevision: number
  id: string
  label: string
}

export interface SelectionState {
  height: number
  id: string
  width: number
}

export interface EditSessionState {
  activeJobId: string | null
  focus: string | null
  headParent: number | null
  headRevision: number
  id: string
  locks: SessionLock[]
  notifyRoute: NotificationRoute | null
  ownerId: string
  pending: PendingClarification | null
  selection: SelectionState | null
  version: number
}

export interface JobPlan {
  baseRevision: number
  baseVersion: number
  operation: EditOperation
  selectionId: string | null
}

export type JobPlanError = JobInProgressError | LockedSessionError | SelectionRequiredError | StaleRevisionError
export type UndoError = LockedUndoError | NothingToUndoError | StaleRevisionError

const LOCK_BLIND_OPERATIONS: ReadonlySet<EditOperation> = new Set(['move', 'remove'])

export class EditSession {
  public constructor(private readonly state: EditSessionState) {}

  public static isCurrent(baseVersion: number, currentVersion: number): boolean {
    return baseVersion === currentVersion
  }

  public planJob(operation: EditOperation, expectedRevision?: number): Result<JobPlan, JobPlanError> {
    const fresh = this.requireRevision(expectedRevision)
    if (fresh.isErr()) return Err(fresh.unwrapErr())
    if (this.state.activeJobId !== null) return Err(new JobInProgressError(this.state.activeJobId))
    const guarded = this.guardLocks(operation)
    if (guarded.isErr()) return Err(guarded.unwrapErr())

    return this.inputSelection(operation).map((selectionId) => ({
      baseRevision: this.state.headRevision,
      baseVersion: this.state.version,
      operation,
      selectionId,
    }))
  }

  public undo(expectedRevision?: number): Result<number, UndoError> {
    const fresh = this.requireRevision(expectedRevision)
    if (fresh.isErr()) return Err(fresh.unwrapErr())
    if (this.state.headParent === null) return Err(new NothingToUndoError())
    const pinned = this.state.locks.filter(({ anchorRevision }) => anchorRevision === this.state.headRevision)
    if (pinned.length > 0) return Err(new LockedUndoError(pinned.map(({ label }) => label)))

    return Ok(this.state.headParent)
  }

  public guardLocks(operation: EditOperation): Result<void, LockedSessionError> {
    if (!LOCK_BLIND_OPERATIONS.has(operation) || this.state.locks.length === 0) return Ok(undefined)

    return Err(new LockedSessionError(this.state.locks.map(({ label }) => label)))
  }

  private inputSelection(operation: EditOperation): Result<string | null, SelectionRequiredError> {
    if (operation === 'segment' || operation === 'agent') return Ok(null)
    const selection = this.state.selection

    return selection === null ? Err(new SelectionRequiredError()) : Ok(selection.id)
  }

  private requireRevision(expectedRevision: number | undefined): Result<void, StaleRevisionError> {
    if (expectedRevision === undefined || expectedRevision === this.state.headRevision) return Ok(undefined)

    return Err(new StaleRevisionError(expectedRevision, this.state.headRevision))
  }
}
