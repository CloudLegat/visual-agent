import type { JobView, RevisionView } from '@/modules/editing/application/ports/session-read.port'
import type { CreativeSize } from '@/modules/editing/domain/agent/creative-layout'

type RefusalReason = 'changed_meanwhile' | 'could_not_apply' | 'not_found' | 'not_understood' | 'took_too_long' | 'unavailable'

type PublicResult =
  | { kind: 'answer', text: string }
  | { kind: 'question' }
  | { kind: 'refused', reason: RefusalReason }
  | { kind: 'version', version: number }

export type PublicJob = { result: PublicResult, state: 'done' } | { state: 'queued' | 'working' }

const NOT_UNDERSTOOD = new Set([
  'empty', 'invalid_move', 'missing_prompt', 'missing_target', 'plan_invalid', 'too_many_steps', 'unclear', 'undo_mixed', 'undo_not_requested', 'unlock_not_requested',
])
const NOT_FOUND = new Set(['library_not_found', 'target_not_found'])
const SPOKEN = new Set(['answered', 'clarify', 'unlocked'])
const LEADING_MARK = /^[^\p{L}\p{N}«"“]+/u

function refusalReason(code: string | null): RefusalReason {
  if (code === null) return 'could_not_apply'
  if (code === 'timeout') return 'took_too_long'
  if (NOT_FOUND.has(code)) return 'not_found'

  return NOT_UNDERSTOOD.has(code) ? 'not_understood' : 'could_not_apply'
}

function spoken(job: JobView): PublicResult {
  const text = (job.reply ?? '').replace(LEADING_MARK, '').trim()
  if (job.outcome === 'clarify') return { kind: 'question' }

  return text === '' ? { kind: 'refused', reason: 'not_understood' } : { kind: 'answer', text }
}

function finished(job: JobView): PublicResult {
  if (job.status === 'stale') return { kind: 'refused', reason: 'changed_meanwhile' }
  if (job.outcome === 'refused') return { kind: 'refused', reason: refusalReason(job.errorCode) }
  if (job.status === 'failed') return { kind: 'refused', reason: 'unavailable' }

  return isSpoken(job) ? spoken(job) : produced(job)
}

function isSpoken({ outcome }: JobView): boolean {
  return outcome !== null && SPOKEN.has(outcome)
}

function produced({ image }: JobView): PublicResult {
  return image === null ? { kind: 'refused', reason: 'could_not_apply' } : { kind: 'version', version: image.revision }
}

export function presentJob(job: JobView): PublicJob {
  if (job.status === 'queued') return { state: 'queued' }
  if (job.status === 'running') return { state: 'working' }

  return { result: finished(job), state: 'done' }
}

export function presentVersions(revisions: readonly RevisionView[]): { created_at: string, number: number, parent: number | null }[] {
  return revisions.map((revision) => ({ created_at: revision.createdAt.toISOString(), number: revision.number, parent: revision.parentNumber }))
}

export function lineage({ head, revisions }: { head: number, revisions: readonly RevisionView[] }): number[] {
  const parents = new Map(revisions.map((revision) => [revision.number, revision.parentNumber]))
  const path: number[] = []
  for (let current: number | null | undefined = head; typeof current === 'number'; current = parents.get(current)) path.push(current)

  return path
}


export interface FirstTurn {
  logoId: string
  size: CreativeSize | undefined
  styleIds: readonly string[]
  text: string
}

export function firstTurnText({ logoId, size, styleIds, text }: FirstTurn): string {
  const lines = [text, `logo: ${logoId}`, styleIds.length > 0 ? `style: ${styleIds.join(', ')}` : null, size === undefined ? null : `size: ${size}`]

  return lines.filter((line) => line !== null).join('\n')
}
