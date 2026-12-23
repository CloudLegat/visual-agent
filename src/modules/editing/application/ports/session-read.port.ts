import type { JobStatus, TurnOutcome } from '@/modules/editing/application/ports/editing-store.port'
import type { EditOperation, SessionLock } from '@/modules/editing/domain/edit-session'
import type { ImageMime } from '@/modules/editing/domain/image-format'

export const SESSION_READ_PORT = Symbol('SESSION_READ_PORT')

export interface AssetRef {
  height: number
  id: string
  mime: ImageMime
  width: number
}

export interface AssetContent {
  bytes: Buffer
  mime: ImageMime
}

export interface JobView {
  attempts: number
  errorCode: string | null
  finishedVersion: number | null
  id: string
  image: { assetId: string, revision: number } | null
  lockLabels: string[] | null
  operation: EditOperation
  outcome: TurnOutcome | null
  reply: string | null
  resultRevision: number | null
  sessionId: string
  status: JobStatus
}

export interface SessionView {
  activeJob: JobView | null
  canUndo: boolean
  headRevision: number
  id: string
  image: AssetRef
  locks: SessionLock[]
  pendingQuestion: string | null
  selection: { mask: AssetRef, overlay: AssetRef | null } | null
  version: number
}

export interface RevisionView {
  createdAt: Date
  imageAssetId: string
  number: number
  parentNumber: number | null
}

export interface SessionReadPort {
  asset(request: { assetId: string, ownerId: string }): Promise<AssetContent | null>
  job(request: { jobId: string, ownerId: string }): Promise<JobView | null>
  latestSession(ownerId: string): Promise<string | null>
  revisions(request: { ownerId: string, sessionId: string }): Promise<RevisionView[] | null>
  session(request: { ownerId: string, sessionId: string }): Promise<SessionView | null>
}
