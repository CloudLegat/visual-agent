import type { EntityManager } from 'typeorm'

import type { DirectCommand, DirectResult, KnownJob, NewSessionJob, SessionUnitOfWork } from '@/modules/editing/application/ports/editing-store.port'
import type { EditSessionState, PendingClarification } from '@/modules/editing/domain/edit-session'

import { insertJob } from './editing-sql'

export class TypeormSessionUnitOfWork implements SessionUnitOfWork {
  public constructor(private readonly manager: EntityManager, public readonly session: EditSessionState) {}

  public async enqueue(job: NewSessionJob): Promise<string> {
    return insertJob(this.manager, { ...job, ownerId: this.session.ownerId, sessionId: this.session.id })
  }

  public async findJob(idempotencyKey: string): Promise<KnownJob | null> {
    const [row] = await this.manager.query<{ direct: DirectResult | null, finished_version: number | null, id: string }[]>(`
      SELECT id, finished_version, CASE WHEN turn ->> 'source' = 'direct' THEN turn -> 'result' END AS direct
      FROM main.edit_jobs WHERE owner_id = $1 AND idempotency_key = $2
    `, [this.session.ownerId, idempotencyKey])

    return row === undefined ? null : { direct: row.direct, id: row.id, version: row.finished_version }
  }

  public async recordDirect({ idempotencyKey, instruction, reply, result }: DirectCommand): Promise<{ jobId: string, version: number }> {
    const [row] = await this.manager.query<{ finished_version: number, id: string }[]>(`
      INSERT INTO main.edit_jobs (
        session_id, owner_id, idempotency_key, operation, base_revision, base_version, instruction,
        status, outcome, reply, turn, result_revision, finished_at, finished_version, lock_labels
      )
      SELECT s.id, s.owner_id, $2, 'agent', $3, $4, $5, 'succeeded', $6, $7, $8, $9, now(), s.version,
        COALESCE((SELECT array_agg(l.label ORDER BY l.created_at) FROM main.session_locks l WHERE l.session_id = s.id AND l.released_at IS NULL), '{}')
      FROM main.edit_sessions s WHERE s.id = $1
      RETURNING id, finished_version
    `, [
      this.session.id, idempotencyKey, this.session.headRevision, this.session.version, instruction, result.kind, reply,
      JSON.stringify({ result, source: 'direct' }), result.kind === 'undone' ? result.revision : null,
    ])
    if (row === undefined) throw new Error('Direct command insert returned no row')

    return { jobId: row.id, version: row.finished_version }
  }

  public async moveHead(revision: number): Promise<void> {
    await this.manager.query(
      'UPDATE main.edit_sessions SET head_revision = $2, version = version + 1, updated_at = now() WHERE id = $1',
      [this.session.id, revision],
    )
  }

  public async releaseLocks(lockIds: readonly string[]): Promise<void> {
    if (lockIds.length === 0) return
    await this.manager.query(
      'UPDATE main.session_locks SET released_at = now() WHERE session_id = $1 AND id = ANY($2::uuid[]) AND released_at IS NULL', [this.session.id, lockIds],
    )
    await this.manager.query('UPDATE main.edit_sessions SET version = version + 1, updated_at = now() WHERE id = $1', [this.session.id])
  }

  public async setClarification(pending: PendingClarification | null): Promise<void> {
    await this.manager.query(
      'UPDATE main.edit_sessions SET pending_clarification = $2, updated_at = now() WHERE id = $1', [this.session.id, pending === null ? null : JSON.stringify(pending)],
    )
  }
}
