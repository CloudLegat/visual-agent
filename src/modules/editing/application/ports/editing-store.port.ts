import type { EditOperation, EditSessionState, JobPlan, PendingClarification } from '@/modules/editing/domain/edit-session'
import type { ImageInfo } from '@/modules/editing/domain/image-format'
import type { NotificationRoute } from '@/modules/editing/domain/notification-route'

import type { Layers, NamedObject, Project } from './library.port'

export const EDITING_STORE_PORT = Symbol('EDITING_STORE_PORT')

export type JobStatus = 'failed' | 'queued' | 'running' | 'stale' | 'succeeded'

export interface StoredImage {
  bytes: Buffer
  info: ImageInfo
}

export interface SessionKey {
  ownerId: string
  sessionId: string
}

export interface QueuedJob {
  created: boolean
  jobId: string
  sessionId: string
}

export interface StartedSession {
  created: boolean
  jobId: string | null
  sessionId: string
}

export type InitialAction = { instruction: string, kind: 'agent' } | { kind: 'none' } | { kind: 'segment' }

export interface StoredLock {
  id: string
  label: string
  mask: Buffer
}

export interface AgentJobInput {
  project: Project
  focus: string | null
  followUp: PendingClarification | null
  instruction: string
  locks: StoredLock[]
}

export type TurnOutcome = 'answered' | 'applied' | 'clarify' | 'refused' | 'undone' | 'unlocked'

export type DirectResult =
  | { kind: 'undone', revision: number }
  | { kind: 'unlocked', labels: string[], target: string | null }

export interface KnownJob {
  direct: DirectResult | null
  id: string
  version: number | null
}

export interface DirectCommand {
  idempotencyKey: string
  instruction: string
  reply: string
  result: DirectResult
}

export interface AgentTurnRecord {
  layers?: Layers | null
  memory?: NamedObject
  footprint?: StoredImage
  accepted?: boolean
  clarification?: PendingClarification
  errorCode?: string
  focus?: string | null
  image?: StoredImage | null
  newLocks?: { label: string, mask: StoredImage }[]
  outcome: TurnOutcome
  releasedLockIds?: string[]
  reply: string
  turn: object
}

export interface JobFailure {
  code: string
  message: string
}

export interface JobState {
  attempts: number
  baseRevision: number
  baseVersion: number
  id: string
  leaseExpired: boolean
  operation: EditOperation
  ownerId: string
  sessionId: string
  status: JobStatus
  stuck: boolean
}

export interface ClaimedJob {
  agent: AgentJobInput | null
  attempts: number
  baseVersion: number
  dx: number | null
  dy: number | null
  id: string
  image: Buffer
  mask: Buffer | null
  operation: EditOperation
  sessionVersion: number
}

export interface NewSessionJob extends JobPlan {
  agent?: { followUp: PendingClarification | null, instruction: string }
  dx: number | null
  dy: number | null
  idempotencyKey: string
}

export interface SessionUnitOfWork {
  readonly session: EditSessionState
  enqueue(job: NewSessionJob): Promise<string>
  findJob(idempotencyKey: string): Promise<KnownJob | null>
  moveHead(revision: number): Promise<void>
  recordDirect(command: DirectCommand): Promise<{ jobId: string, version: number }>
  releaseLocks(lockIds: readonly string[]): Promise<void>
  setClarification(pending: PendingClarification | null): Promise<void>
}

export interface JobUnitOfWork {
  readonly job: JobState
  readonly session: EditSessionState
  applyRevision(output: { image: StoredImage, keepSelection: boolean, mask: StoredImage }): Promise<number>
  applySelection(output: { mask: StoredImage, overlay: StoredImage }): Promise<void>
  fail(failure: JobFailure): Promise<void>
  finishTurn(record: AgentTurnRecord): Promise<void>
  markStale(trace: object | null): Promise<void>
  republish(): Promise<void>
  retry(request: { delayMs: number, failure: JobFailure }): Promise<void>
}

export interface EditingStorePort {
  claimJob(claim: { attempt: number, jobId: string }): Promise<ClaimedJob | null>
  inJob<T>(jobId: string, work: (uow: JobUnitOfWork) => Promise<T>): Promise<T | null>
  inSession<T>(key: SessionKey, work: (uow: SessionUnitOfWork) => Promise<T>): Promise<T | null>
  recoverableJobs(request: { limit: number, stuckAfterMs: number }): Promise<string[]>
  startSession(request: { idempotencyKey: string, image: StoredImage, initial: InitialAction, notifyRoute: NotificationRoute | null, ownerId: string }): Promise<StartedSession>
}
