import type { DataSource } from 'typeorm'

import { Injectable } from '@nestjs/common'

import type { AssetContent, AssetRef, JobView, RevisionView, SessionReadPort, SessionView } from '@/modules/editing/application/ports/session-read.port'
import type { PendingClarification, SessionLock } from '@/modules/editing/domain/edit-session'
import type { ImageMime } from '@/modules/editing/domain/image-format'

import { DatabaseModule } from '@/platform/database/database.module'

import { isUuid } from './editing-sql'

interface AssetColumns {
  height: number
  id: string
  mime_type: ImageMime
  width: number
}

interface SessionRow {
  head_revision: number
  id: string
  image: AssetColumns
  locks: SessionLock[]
  mask: AssetColumns | null
  overlay: AssetColumns | null
  parent_number: number | null
  pending_clarification: PendingClarification | null
  version: number
}

interface JobRow {
  attempts: number
  error_code: string | null
  finished_version: number | null
  id: string
  image_asset_id: string | null
  image_revision: number | null
  lock_labels: string[] | null
  operation: JobView['operation']
  outcome: JobView['outcome']
  reply: string | null
  result_revision: number | null
  session_id: string
  status: JobView['status']
}

const assetJson = (alias: string): string =>
  `CASE WHEN ${alias}.id IS NULL THEN NULL ELSE json_build_object('id', ${alias}.id, 'mime_type', ${alias}.mime_type, 'width', ${alias}.width, 'height', ${alias}.height) END`

function toAsset(columns: AssetColumns): AssetRef {
  return { height: columns.height, id: columns.id, mime: columns.mime_type, width: columns.width }
}

function toSelection(row: SessionRow): SessionView['selection'] {
  if (row.mask === null) return null

  return { mask: toAsset(row.mask), overlay: row.overlay === null ? null : toAsset(row.overlay) }
}

function toJob(row: JobRow): JobView {
  return {
    attempts: row.attempts,
    errorCode: row.error_code,
    finishedVersion: row.finished_version,
    id: row.id,
    image: row.image_asset_id === null || row.image_revision === null ? null : { assetId: row.image_asset_id, revision: row.image_revision },
    lockLabels: row.lock_labels,
    operation: row.operation,
    outcome: row.outcome,
    reply: row.reply,
    resultRevision: row.result_revision,
    sessionId: row.session_id,
    status: row.status,
  }
}

const jobSelect = `
  SELECT j.id, j.session_id, j.operation, j.status, j.attempts, j.error_code, j.result_revision, j.finished_version, j.outcome, j.reply, j.lock_labels,
    r.number AS image_revision, r.image_asset_id
  FROM main.edit_jobs j
  LEFT JOIN main.revisions r ON r.session_id = j.session_id AND r.number = COALESCE(j.result_revision, j.base_revision)
`

@Injectable()
export class SessionReadAdapter implements SessionReadPort {
  public constructor(@DatabaseModule.InjectDataSource() private readonly dataSource: DataSource) {}

  public async asset({ assetId, ownerId }: { assetId: string, ownerId: string }): Promise<AssetContent | null> {
    if (!isUuid(assetId)) return null
    const [row] = await this.dataSource.query<{ content: Buffer, mime_type: ImageMime }[]>(
      'SELECT content, mime_type FROM main.assets WHERE id = $1 AND owner_id = $2', [assetId, ownerId],
    )

    return row === undefined ? null : { bytes: row.content, mime: row.mime_type }
  }

  public async job({ jobId, ownerId }: { jobId: string, ownerId: string }): Promise<JobView | null> {
    if (!isUuid(jobId)) return null
    const [row] = await this.dataSource.query<JobRow[]>(`${jobSelect} WHERE j.id = $1 AND j.owner_id = $2`, [jobId, ownerId])

    return row === undefined ? null : toJob(row)
  }

  public async latestSession(ownerId: string): Promise<string | null> {
    const [row] = await this.dataSource.query<{ id: string }[]>(
      'SELECT id FROM main.edit_sessions WHERE owner_id = $1 ORDER BY created_at DESC LIMIT 1', [ownerId],
    )

    return row?.id ?? null
  }

  public async revisions({ ownerId, sessionId }: { ownerId: string, sessionId: string }): Promise<RevisionView[] | null> {
    if (!isUuid(sessionId)) return null
    const rows = await this.dataSource.query<{ created_at: Date, image_asset_id: string, number: number, parent_number: number | null }[]>(`
      SELECT r.number, r.parent_number, r.image_asset_id, r.created_at
      FROM main.revisions r
      JOIN main.edit_sessions s ON s.id = r.session_id
      WHERE r.session_id = $1 AND s.owner_id = $2
      ORDER BY r.number
    `, [sessionId, ownerId])

    return rows.length === 0 ? null : rows.map((row) => ({ createdAt: row.created_at, imageAssetId: row.image_asset_id, number: row.number, parentNumber: row.parent_number }))
  }

  public async session({ ownerId, sessionId }: { ownerId: string, sessionId: string }): Promise<SessionView | null> {
    if (!isUuid(sessionId)) return null
    const [row] = await this.dataSource.query<SessionRow[]>(`
      SELECT s.id, s.head_revision, s.version, r.parent_number, s.pending_clarification,
        COALESCE((
          SELECT json_agg(json_build_object('anchorRevision', l.anchor_revision, 'id', l.id, 'label', l.label) ORDER BY l.created_at)
          FROM main.session_locks l WHERE l.session_id = s.id AND l.released_at IS NULL
        ), '[]'::json) AS locks,
        ${assetJson('image')} AS image, ${assetJson('mask')} AS mask, ${assetJson('overlay')} AS overlay
      FROM main.edit_sessions s
      JOIN main.revisions r ON r.session_id = s.id AND r.number = s.head_revision
      JOIN main.assets image ON image.id = r.image_asset_id
      LEFT JOIN LATERAL (
        SELECT mask_asset_id, overlay_asset_id FROM main.selections
        WHERE session_id = s.id AND revision_number = s.head_revision
        ORDER BY sequence DESC LIMIT 1
      ) sel ON true
      LEFT JOIN main.assets mask ON mask.id = sel.mask_asset_id
      LEFT JOIN main.assets overlay ON overlay.id = sel.overlay_asset_id
      WHERE s.id = $1 AND s.owner_id = $2
    `, [sessionId, ownerId])
    if (row === undefined) return null
    const [active] = await this.dataSource.query<JobRow[]>(
      `${jobSelect} WHERE j.session_id = $1 AND j.status IN ('queued', 'running')`, [sessionId],
    )

    return {
      activeJob: active === undefined ? null : toJob(active),
      canUndo: row.parent_number !== null,
      headRevision: row.head_revision,
      id: row.id,
      image: toAsset(row.image),
      locks: row.locks,
      pendingQuestion: row.pending_clarification?.question ?? null,
      selection: toSelection(row),
      version: row.version,
    }
  }
}
