import type { DataSource, EntityManager } from 'typeorm'

import { Inject, Injectable } from '@nestjs/common'

import type { EditingSettingsPort } from '@/modules/editing/application/ports/editing-settings.port'
import type {
  AgentJobInput,
  ClaimedJob,
  EditingStorePort,
  JobState,
  JobUnitOfWork,
  SessionKey,
  SessionUnitOfWork,
  StartedSession,
  StoredLock,
} from '@/modules/editing/application/ports/editing-store.port'
import type { EditOperation, PendingClarification } from '@/modules/editing/domain/edit-session'

import { EDITING_SETTINGS_PORT } from '@/modules/editing/application/ports/editing-settings.port'
import { DatabaseModule } from '@/platform/database/database.module'

import { insertAsset, insertJob, isUuid, lockSession } from './editing-sql'
import { TypeormJobUnitOfWork } from './job-unit-of-work'
import { TypeormSessionUnitOfWork } from './session-unit-of-work'

type StartSessionRecord = Parameters<EditingStorePort['startSession']>[0]

interface ClaimRow {
  base_revision: number
  owner_id: string
  attempts: number
  base_version: number
  dx: number | null
  dy: number | null
  focus_target: string | null
  follow_up: PendingClarification | null
  id: string
  image: Buffer
  instruction: string | null
  mask: Buffer | null
  operation: EditOperation
  session_id: string
  session_version: number
}

interface JobRow {
  attempts: number
  base_revision: number
  base_version: number
  id: string
  lease_expired: boolean
  operation: EditOperation
  owner_id: string
  session_id: string
  status: JobState['status']
  stuck: boolean
}

function toJobState(row: JobRow): JobState {
  return {
    attempts: row.attempts,
    baseRevision: row.base_revision,
    baseVersion: row.base_version,
    id: row.id,
    leaseExpired: row.lease_expired,
    operation: row.operation,
    ownerId: row.owner_id,
    sessionId: row.session_id,
    status: row.status,
    stuck: row.stuck,
  }
}

@Injectable()
export class EditingStoreAdapter implements EditingStorePort {
  public constructor(
    @DatabaseModule.InjectDataSource() private readonly dataSource: DataSource,
    @Inject(EDITING_SETTINGS_PORT) private readonly settings: EditingSettingsPort,
  ) { }

  public async claimJob({ attempt, jobId }: { attempt: number, jobId: string }): Promise<ClaimedJob | null> {
    const [row] = await this.dataSource.query<ClaimRow[]>(`
      WITH claimed AS (
        UPDATE main.edit_jobs
        SET claimed_at=now(), status = 'running', attempts = $2, updated_at = now(),
          lease_expires_at = now() + (CASE WHEN operation = 'agent' THEN $4::integer ELSE $3::integer END) * interval '1 millisecond'
        WHERE id = $1 AND status = 'queued' AND attempts = $2 - 1
        RETURNING id, session_id, base_revision, base_version, selection_id, operation, dx, dy, attempts, instruction, follow_up
      )
      SELECT c.id, s.owner_id,c.base_revision,c.session_id, c.operation, c.dx, c.dy, c.attempts, c.base_version, s.version AS session_version,
        c.instruction, c.follow_up, s.focus_target, image.content AS image, mask.content AS mask
      FROM claimed c
      JOIN main.edit_sessions s ON s.id = c.session_id
      JOIN main.revisions r ON r.session_id = c.session_id AND r.number = c.base_revision
      JOIN main.assets image ON image.id = r.image_asset_id
      LEFT JOIN main.selections sel ON sel.id = c.selection_id
      LEFT JOIN main.assets mask ON mask.id = sel.mask_asset_id
    `, [jobId, attempt, this.settings.jobLeaseMs, this.settings.agentLeaseMs])
    if (row === undefined) return null

    return {
      agent: await this.agentInput(row),
      attempts: row.attempts,
      baseVersion: row.base_version,
      dx: row.dx,
      dy: row.dy,
      id: row.id,
      image: row.image,
      mask: row.mask,
      operation: row.operation,
      sessionVersion: row.session_version,
    }
  }

  public async inJob<T>(jobId: string, work: (uow: JobUnitOfWork) => Promise<T>): Promise<T | null> {
    if (!isUuid(jobId)) return null

    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      const [owner] = await manager.query<{ owner_id: string, session_id: string }[]>(
        'SELECT session_id, owner_id FROM main.edit_jobs WHERE id = $1', [jobId],
      )
      if (owner === undefined) return null
      const session = await lockSession(manager, { ownerId: owner.owner_id, sessionId: owner.session_id })
      const job = await this.lockJob(manager, jobId)
      if (session === null || job === null) return null

      return work(new TypeormJobUnitOfWork(manager, job, session))
    })
  }

  public async inSession<T>(key: SessionKey, work: (uow: SessionUnitOfWork) => Promise<T>): Promise<T | null> {
    if (!isUuid(key.sessionId)) return null

    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      const session = await lockSession(manager, key)

      return session === null ? null : work(new TypeormSessionUnitOfWork(manager, session))
    })
  }

  public async recoverableJobs({ limit, stuckAfterMs }: { limit: number, stuckAfterMs: number }): Promise<string[]> {
    const rows = await this.dataSource.query<{ id: string }[]>(`
      SELECT j.id FROM main.edit_jobs j
      WHERE (j.status = 'running' AND j.lease_expires_at < now())
        OR (j.status = 'queued' AND j.available_at < now() - $1 * interval '1 millisecond' AND NOT EXISTS (
          SELECT 1 FROM main.outbox_events o WHERE o.published_at IS NULL AND o.payload ->> 'jobId' = j.id::text
        ))
      ORDER BY j.created_at
      LIMIT $2
    `, [stuckAfterMs, limit])

    return rows.map(({ id }) => id)
  }

  public async startSession({ idempotencyKey, image, initial, notifyRoute, ownerId }: StartSessionRecord): Promise<StartedSession> {
    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      const [session] = await manager.query<{ id: string }[]>(`
        INSERT INTO main.edit_sessions (owner_id, idempotency_key, head_revision, latest_revision, notify_route)
        VALUES ($1, $2, 1, 1, $3)
        ON CONFLICT (owner_id, idempotency_key) DO NOTHING
        RETURNING id
      `, [ownerId, idempotencyKey, notifyRoute])
      if (session === undefined) return this.existingStart(manager, { idempotencyKey, ownerId })
      const imageId = await insertAsset(manager, { image, kind: 'image', ownerId })
      await manager.query(
        "INSERT INTO main.revisions (session_id, number, operation, image_asset_id) VALUES ($1, 1, 'upload', $2)", [session.id, imageId],
      )
      if (initial.kind === 'none') return { created: true, jobId: null, sessionId: session.id }
      const agent = initial.kind === 'agent' ? { agent: { followUp: null, instruction: initial.instruction } } : {}
      const jobId = await insertJob(manager, {
        ...agent, baseRevision: 1, baseVersion: 1, dx: null, dy: null, idempotencyKey, operation: initial.kind, ownerId, selectionId: null, sessionId: session.id,
      })

      return { created: true, jobId, sessionId: session.id }
    })
  }

  private async agentInput(row: ClaimRow): Promise<AgentJobInput | null> {
    if (row.instruction === null) return null
    const locks = await this.dataSource.query<{ id: string, label: string, mask: Buffer }[]>(`
      SELECT l.id, l.label, a.content AS mask FROM main.session_locks l JOIN main.assets a ON a.id = l.mask_asset_id
      WHERE l.session_id = $1 AND l.released_at IS NULL ORDER BY l.created_at
    `, [row.session_id])

    return { focus: row.focus_target, followUp: row.follow_up, instruction: row.instruction, locks: locks satisfies StoredLock[], project: { owner: row.owner_id, revision: row.base_revision, session: row.session_id } }
  }

  private async existingStart(manager: EntityManager, { idempotencyKey, ownerId }: { idempotencyKey: string, ownerId: string }): Promise<StartedSession> {
    const [row] = await manager.query<{ job_id: string | null, session_id: string }[]>(`
      SELECT s.id AS session_id, j.id AS job_id
      FROM main.edit_sessions s
      LEFT JOIN main.edit_jobs j ON j.session_id = s.id AND j.owner_id = s.owner_id AND j.idempotency_key = s.idempotency_key
      WHERE s.owner_id = $1 AND s.idempotency_key = $2
    `, [ownerId, idempotencyKey])
    if (row === undefined) throw new Error('Concurrent upload with the same idempotency key has not committed')

    return { created: false, jobId: row.job_id, sessionId: row.session_id }
  }

  private async lockJob(manager: EntityManager, jobId: string): Promise<JobState | null> {
    const [row] = await manager.query<JobRow[]>(`
      SELECT id, session_id, owner_id, operation, base_revision, base_version, status, attempts,
        COALESCE(lease_expires_at < now(), false) AS lease_expired,
        (status = 'queued' AND available_at < now() - $2 * interval '1 millisecond') AS stuck
      FROM main.edit_jobs WHERE id = $1
      FOR UPDATE
    `, [jobId, this.settings.stuckJobMs])

    return row === undefined ? null : toJobState(row)
  }
}
