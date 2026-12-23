import type { EntityManager } from 'typeorm'

import type { AgentTurnRecord, JobFailure, JobState, JobStatus, JobUnitOfWork, StoredImage } from '@/modules/editing/application/ports/editing-store.port'
import type { NamedObject } from '@/modules/editing/application/ports/library.port'
import type { EditSessionState } from '@/modules/editing/domain/edit-session'

import { refusalReply } from '@/modules/editing/application/agent/agent-reply'

import { EDITING_EVENTS_EXCHANGE, insertAsset, insertOutbox, jobFinishedRoutingKey, requestAttempt } from './editing-sql'

interface Finish {
  discarded?: object | null
  failure?: JobFailure
  turn?: AgentTurnRecord
  resultRevision?: number
  resultSelectionId?: string
  status: Extract<JobStatus, 'failed' | 'stale' | 'succeeded'>
}

function turnFinish(turn: AgentTurnRecord, revision: number | null): Finish {
  const refused = turn.outcome === 'refused'
  const failure = refused ? { failure: { code: turn.errorCode ?? 'refused', message: turn.reply } } : {}

  return { ...failure, ...revision === null ? {} : { resultRevision: revision }, status: refused ? 'failed' : 'succeeded', turn }
}

export class TypeormJobUnitOfWork implements JobUnitOfWork {
  public constructor(
    private readonly manager: EntityManager,
    public readonly job: JobState,
    public readonly session: EditSessionState,
  ) { }

  public async applyRevision({ image, keepSelection, mask }: { image: StoredImage, keepSelection: boolean, mask: StoredImage }): Promise<number> {
    const revision = await this.insertRevision({ image, mask })
    if (keepSelection) await this.select({ maskId: revision.maskId ?? '', overlayId: null, revision: revision.number })
    await this.finish({ resultRevision: revision.number, status: 'succeeded' })

    return revision.number
  }

  public async finishTurn(turn: AgentTurnRecord): Promise<void> {
    if (!await this.saveMetadata(turn)) return
    const revision = await this.turnRevision(turn)
    await this.saveLayers(turn, revision)
    const lockChanges = await this.applyLocks(turn, revision ?? this.job.baseRevision)
    if (turn.outcome === 'applied') await this.manager.query('UPDATE main.edit_sessions SET focus_target = $2 WHERE id = $1', [this.job.sessionId, turn.focus ?? null])
    if (revision === null && lockChanges) await this.bumpVersion()
    await this.finish(turnFinish(turn, revision))
  }

  private async saveMetadata(turn: AgentTurnRecord): Promise<boolean> {
    if (turn.accepted !== undefined) {
      await this.manager.query(`UPDATE main.edit_jobs SET accepted=$4 WHERE owner_id=$1 AND session_id=$2 AND id=(
        SELECT job_id FROM main.revisions WHERE session_id=$2 AND number=$3)`, [this.job.ownerId, this.job.sessionId, this.job.baseRevision, turn.accepted])
    }

    if (turn.memory !== undefined && !await this.remember(turn.memory)) {
      await this.finish(turnFinish({ outcome: 'refused', reply: refusalReply('unclear', null), turn: { ...turn.turn, refusal: 'duplicate_label' } }, null))

      return false
    }

    return true
  }

  private async saveLayers(turn: AgentTurnRecord, revision: number | null): Promise<void> {
    if (turn.layers != null && revision !== null) {
      await this.manager.query('INSERT INTO main.layers (session_id,revision,selection,fields,lighting,backdrop) VALUES ($1,$2,$3,$4,$5,$6)', [this.job.sessionId, revision, turn.layers.selection, turn.layers.fields, turn.layers.lighting, turn.layers.backdrop ?? null])
    }
  }

  private async remember(item: NamedObject): Promise<boolean> {
    const rows = await this.manager.query<{ job_id: string }[]>(`
      INSERT INTO main.named_objects(job_id,owner_id,label,subject,description,crop,mask,embedding)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8::vector) ON CONFLICT DO NOTHING RETURNING job_id
    `, [this.job.id, this.job.ownerId, item.label, item.subject, item.description, item.crop, item.mask, JSON.stringify(item.vector)])

    return rows.length === 1
  }

  private async turnRevision(turn: AgentTurnRecord): Promise<number | null> {
    if (turn.outcome === 'undone') {
      const target = this.session.headParent ?? this.session.headRevision
      await this.moveHead(target)

      return target
    }

    return turn.image == null ? null : (await this.insertRevision({ image: turn.image, mask: turn.footprint ?? null })).number
  }

  private async insertRevision({ image, mask }: { image: StoredImage, mask: StoredImage | null }): Promise<{ maskId: string | null, number: number }> {
    const [row] = await this.manager.query<{ head_revision: number }[]>(`
      WITH advanced AS (
        UPDATE main.edit_sessions
        SET head_revision = latest_revision + 1, latest_revision = latest_revision + 1, version = version + 1, updated_at = now()
        WHERE id = $1
        RETURNING head_revision
      )
      SELECT head_revision FROM advanced
    `, [this.job.sessionId])
    if (row === undefined) throw new Error(`Session ${this.job.sessionId} disappeared`)
    const imageId = await this.asset(image, 'image')
    const maskId = mask === null ? null : await this.asset(mask, 'mask')
    await this.manager.query(`
      INSERT INTO main.revisions (session_id, number, parent_number, operation, image_asset_id, result_mask_asset_id, job_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
    `, [this.job.sessionId, row.head_revision, this.job.baseRevision, this.job.operation, imageId, maskId, this.job.id])

    return { maskId, number: row.head_revision }
  }

  private async applyLocks({ newLocks = [], releasedLockIds = [] }: AgentTurnRecord, anchorRevision: number): Promise<boolean> {
    for (const lock of newLocks) {
      const maskId = await this.asset(lock.mask, 'mask')
      await this.manager.query(`
        INSERT INTO main.session_locks (session_id, owner_id, label, mask_asset_id, anchor_revision, created_job_id) VALUES ($1, $2, $3, $4, $5, $6)
      `, [this.job.sessionId, this.job.ownerId, lock.label, maskId, anchorRevision, this.job.id])
    }

    if (releasedLockIds.length > 0) {
      await this.manager.query(`
        UPDATE main.session_locks SET released_at = now(), released_job_id = $3
        WHERE session_id = $1 AND id = ANY($2::uuid[]) AND released_at IS NULL
      `, [this.job.sessionId, releasedLockIds, this.job.id])
    }

    return newLocks.length + releasedLockIds.length > 0
  }

  private async bumpVersion(): Promise<void> {
    await this.manager.query('UPDATE main.edit_sessions SET version = version + 1, updated_at = now() WHERE id = $1', [this.job.sessionId])
  }

  private async moveHead(revision: number): Promise<void> {
    await this.manager.query('UPDATE main.edit_sessions SET head_revision = $2, version = version + 1, updated_at = now() WHERE id = $1', [this.job.sessionId, revision])
  }

  public async applySelection({ mask, overlay }: { mask: StoredImage, overlay: StoredImage }): Promise<void> {
    const maskId = await this.asset(mask, 'mask')
    const overlayId = await this.asset(overlay, 'overlay')
    await this.bumpVersion()
    const selectionId = await this.select({ maskId, overlayId, revision: this.job.baseRevision })
    await this.finish({ resultSelectionId: selectionId, status: 'succeeded' })
  }

  public async fail(failure: JobFailure): Promise<void> {
    await this.finish({ failure, status: 'failed' })
  }

  public async markStale(discarded: object | null): Promise<void> {
    await this.finish({ discarded, status: 'stale' })
  }

  public async republish(): Promise<void> {
    await this.manager.query('UPDATE main.edit_jobs SET available_at = now(), updated_at = now() WHERE id = $1', [this.job.id])
    await requestAttempt(this.manager, { attempt: this.job.attempts + 1, delayMs: 0, jobId: this.job.id })
  }

  public async retry({ delayMs, failure }: { delayMs: number, failure: JobFailure }): Promise<void> {
    await this.manager.query(`
      UPDATE main.edit_jobs
      SET status = 'queued', lease_expires_at = NULL, available_at = now() + $2 * interval '1 millisecond',
        error_code = $3, error_message = $4, updated_at = now()
      WHERE id = $1
    `, [this.job.id, delayMs, failure.code, failure.message])
    await requestAttempt(this.manager, { attempt: this.job.attempts + 1, delayMs, jobId: this.job.id })
  }

  private async asset(image: StoredImage, kind: 'image' | 'mask' | 'overlay'): Promise<string> {
    return insertAsset(this.manager, { image, kind, ownerId: this.job.ownerId })
  }

  private async select({ maskId, overlayId, revision }: { maskId: string, overlayId: string | null, revision: number }): Promise<string> {
    const [row] = await this.manager.query<{ id: string }[]>(`
      INSERT INTO main.selections (session_id, revision_number, mask_asset_id, overlay_asset_id, job_id)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING id
    `, [this.job.sessionId, revision, maskId, overlayId, this.job.id])
    if (row === undefined) throw new Error('Selection insert returned no row')

    return row.id
  }

  private async finish(finish: Finish): Promise<void> {
    await this.manager.query(`
      UPDATE main.edit_jobs
      SET status = $2, result_revision = $3, result_selection_id = $4, error_code = $5, error_message = $6,
        outcome = $7, reply = $8, turn = $9,
        lease_expires_at = NULL, finished_at = now(), updated_at = now(),
        finished_version = (SELECT version FROM main.edit_sessions WHERE id = session_id),
        lock_labels = COALESCE((
          SELECT array_agg(l.label ORDER BY l.created_at) FROM main.session_locks l WHERE l.session_id = edit_jobs.session_id AND l.released_at IS NULL
        ), '{}')
      WHERE id = $1
    `, [
      this.job.id, finish.status, finish.resultRevision ?? null, finish.resultSelectionId ?? null, finish.failure?.code ?? null, finish.failure?.message ?? null,
      finish.turn?.outcome ?? null, finish.turn?.reply ?? null, JSON.stringify(finish.turn?.turn ?? finish.discarded),
    ])
    if (this.job.operation === 'agent') await this.settleClarification(finish.turn?.clarification ?? null)
    await this.notify()
  }

  private async settleClarification(pending: AgentTurnRecord['clarification'] | null): Promise<void> {
    await this.manager.query('UPDATE main.edit_sessions SET pending_clarification = $2 WHERE id = $1', [this.job.sessionId, pending === null ? null : JSON.stringify(pending)])
  }

  private async notify(): Promise<void> {
    const route = this.session.notifyRoute
    if (route === null) return
    await insertOutbox(this.manager, {
      delayMs: 0,
      exchange: EDITING_EVENTS_EXCHANGE,
      payload: { jobId: this.job.id, ownerId: this.job.ownerId, sessionId: this.job.sessionId },
      routingKey: jobFinishedRoutingKey(route),
    })
  }
}
