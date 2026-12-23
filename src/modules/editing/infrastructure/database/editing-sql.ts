import type { EntityManager } from 'typeorm'

import { createHash } from 'node:crypto'

import type { StoredImage } from '@/modules/editing/application/ports/editing-store.port'
import type { EditOperation, EditSessionState, PendingClarification, SessionLock } from '@/modules/editing/domain/edit-session'
import type { NotificationRoute } from '@/modules/editing/domain/notification-route'

const EDIT_JOBS_EXCHANGE = 'visual.jobs'
export const EDIT_REQUESTED = 'edit.requested'
export const EDITING_EVENTS_EXCHANGE = 'visual.events'
export const jobFinishedRoutingKey = (route: NotificationRoute): string => `job.finished.${route}`

const uuidPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i

export function isUuid(value: string): boolean {
  return uuidPattern.test(value)
}

export async function insertAsset(
  manager: EntityManager,
  { image, kind, ownerId }: { image: StoredImage, kind: 'image' | 'mask' | 'overlay', ownerId: string },
): Promise<string> {
  const sha256 = createHash('sha256').update(image.bytes).digest('hex')
  const [row] = await manager.query<{ id: string }[]>(`
    INSERT INTO main.assets (owner_id, kind, mime_type, width, height, byte_size, sha256, content)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    RETURNING id
  `, [ownerId, kind, image.info.mime, image.info.width, image.info.height, image.bytes.byteLength, sha256, image.bytes])
  if (row === undefined) throw new Error('Asset insert returned no row')

  return row.id
}

export async function insertOutbox(
  manager: EntityManager,
  event: { delayMs: number, exchange: string, payload: object, routingKey: string },
): Promise<void> {
  await manager.query(`
    INSERT INTO main.outbox_events (event_type, exchange_name, routing_key, payload, available_at)
    VALUES ($1, $2, $1, $3, now() + $4 * interval '1 millisecond')
  `, [event.routingKey, event.exchange, JSON.stringify(event.payload), event.delayMs])
}

export async function requestAttempt(manager: EntityManager, { attempt, delayMs, jobId }: { attempt: number, delayMs: number, jobId: string }): Promise<void> {
  await insertOutbox(manager, { delayMs, exchange: EDIT_JOBS_EXCHANGE, payload: { attempt, jobId }, routingKey: EDIT_REQUESTED })
}

export interface NewJob {
  agent?: { followUp: PendingClarification | null, instruction: string } | undefined
  baseRevision: number
  baseVersion: number
  dx: number | null
  dy: number | null
  idempotencyKey: string
  operation: EditOperation
  ownerId: string
  selectionId: string | null
  sessionId: string
}

export async function insertJob(manager: EntityManager, job: NewJob): Promise<string> {
  const [row] = await manager.query<{ id: string }[]>(`
    INSERT INTO main.edit_jobs (session_id, owner_id, idempotency_key, operation, base_revision, base_version, selection_id, dx, dy, instruction, follow_up)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    RETURNING id
  `, [
    job.sessionId, job.ownerId, job.idempotencyKey, job.operation, job.baseRevision, job.baseVersion, job.selectionId, job.dx, job.dy,
    job.agent?.instruction ?? null, job.agent?.followUp == null ? null : JSON.stringify(job.agent.followUp),
  ])
  if (row === undefined) throw new Error('Job insert returned no row')
  await requestAttempt(manager, { attempt: 1, delayMs: 0, jobId: row.id })

  return row.id
}

interface SessionRow {
  active_job_id: string | null
  focus_target: string | null
  locks: SessionLock[]
  pending_clarification: PendingClarification | null
  head_revision: number
  id: string
  notify_route: NotificationRoute | null
  owner_id: string
  parent_number: number | null
  selection_height: number | null
  selection_id: string | null
  selection_width: number | null
  version: number
}

function toSelection(row: SessionRow): EditSessionState['selection'] {
  if (row.selection_id === null) return null

  return { height: row.selection_height ?? 0, id: row.selection_id, width: row.selection_width ?? 0 }
}

export async function lockSession(manager: EntityManager, { ownerId, sessionId }: { ownerId: string, sessionId: string }): Promise<EditSessionState | null> {
  const locked = await manager.query<unknown[]>(
    'SELECT id FROM main.edit_sessions WHERE id = $1 AND owner_id = $2 FOR UPDATE', [sessionId, ownerId],
  )
  if (locked.length === 0) return null
  const [row] = await manager.query<SessionRow[]>(`
    SELECT s.id, s.owner_id, s.notify_route, s.head_revision, s.version, r.parent_number, s.focus_target, s.pending_clarification,
      COALESCE((
        SELECT json_agg(json_build_object('anchorRevision', l.anchor_revision, 'id', l.id, 'label', l.label) ORDER BY l.created_at)
        FROM main.session_locks l WHERE l.session_id = s.id AND l.released_at IS NULL
      ), '[]'::json) AS locks,
      sel.id AS selection_id, mask.width AS selection_width, mask.height AS selection_height,
      (SELECT j.id FROM main.edit_jobs j WHERE j.session_id = s.id AND j.status IN ('queued', 'running')) AS active_job_id
    FROM main.edit_sessions s
    JOIN main.revisions r ON r.session_id = s.id AND r.number = s.head_revision
    LEFT JOIN LATERAL (
      SELECT id, mask_asset_id FROM main.selections
      WHERE session_id = s.id AND revision_number = s.head_revision
      ORDER BY sequence DESC LIMIT 1
    ) sel ON true
    LEFT JOIN main.assets mask ON mask.id = sel.mask_asset_id
    WHERE s.id = $1
  `, [sessionId])
  if (row === undefined) return null

  return {
    activeJobId: row.active_job_id,
    focus: row.focus_target,
    headParent: row.parent_number,
    headRevision: row.head_revision,
    id: row.id,
    locks: row.locks,
    notifyRoute: row.notify_route,
    ownerId: row.owner_id,
    pending: row.pending_clarification,
    selection: toSelection(row),
    version: row.version,
  }
}
