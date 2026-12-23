import type { CommandBus, QueryBus } from '@nestjs/cqrs'

import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'

import { Err, Ok, type Result } from 'oxide.ts'

import type { SubmitInstructionError, SubmitOutcome } from '@/modules/editing/application/commands/handlers/submit-instruction-command.handler'
import type { StartedSession } from '@/modules/editing/application/ports/editing-store.port'
import type { AssetContent, JobView, SessionView } from '@/modules/editing/application/ports/session-read.port'

import { StartSessionCommand } from '@/modules/editing/application/commands/start-session.command'
import { SubmitInstructionCommand } from '@/modules/editing/application/commands/submit-instruction.command'
import { GetAssetQuery } from '@/modules/editing/application/queries/get-asset.query'
import { GetJobQuery } from '@/modules/editing/application/queries/get-job.query'
import { GetSessionQuery } from '@/modules/editing/application/queries/get-session.query'

import { agentErrorText, agentTexts, locksText } from './agent-texts'

export type ReplyKind = 'answered' | 'applied' | 'clarify' | 'error' | 'refused' | 'stale' | 'undone' | 'unlocked'

export interface DialogueImage {
  bytes: Buffer
  mime: string
  revision: number
}

export interface DialogueReply {
  image: DialogueImage | null
  kind: ReplyKind
  locks: string[]
  text: string
}

export interface OpenedSession {
  reply: DialogueReply | null
  sessionId: string
}

export interface DialogueOptions {
  ownerId: string
  pollMs?: number
  timeoutMs: number
}

const TERMINAL = new Set(['failed', 'stale', 'succeeded'])
const WITH_IMAGE = new Set<ReplyKind>(['applied', 'undone'])

function jobKind(job: JobView): ReplyKind {
  if (job.status === 'stale') return 'stale'
  if (job.status === 'failed') return 'refused'

  return job.outcome ?? 'applied'
}

function jobText(job: JobView): string {
  if (job.status === 'stale') return agentTexts.stale

  return job.reply ?? (job.status === 'failed' ? agentTexts.unavailable : '✅ Готово.')
}

export class AgentDialogue {
  public constructor(
    private readonly buses: { commandBus: CommandBus, queryBus: QueryBus },
    private readonly options: DialogueOptions,
  ) {}

  public async open({ idempotencyKey, image, instruction }: { idempotencyKey: string, image: Buffer, instruction?: string | undefined }): Promise<Result<OpenedSession, Error>> {
    const initial = instruction === undefined ? { kind: 'none' as const } : { instruction, kind: 'agent' as const }
    const started = await this.buses.commandBus.execute<StartSessionCommand, Result<StartedSession, Error>>(
      new StartSessionCommand({ idempotencyKey, image, initial, ownerId: this.options.ownerId }),
    )
    if (started.isErr()) return Err(started.unwrapErr())
    const { jobId, sessionId } = started.unwrap()

    return Ok({ reply: jobId === null ? null : await this.awaitJob(sessionId, jobId), sessionId })
  }

  public async say({ idempotencyKey, sessionId, text }: { idempotencyKey: string, sessionId: string, text: string }): Promise<DialogueReply> {
    const submitted = await this.buses.commandBus.execute<SubmitInstructionCommand, Result<SubmitOutcome, SubmitInstructionError>>(
      new SubmitInstructionCommand({ idempotencyKey, ownerId: this.options.ownerId, sessionId, text }),
    )
    if (submitted.isErr()) return this.error(sessionId, agentErrorText(submitted.unwrapErr()))

    return this.awaitJob(sessionId, submitted.unwrap().jobId)
  }

  public async undo(sessionId: string): Promise<DialogueReply> {
    return this.say({ idempotencyKey: `undo:${randomUUID()}`, sessionId, text: 'отмени' })
  }

  public async current(sessionId: string): Promise<DialogueReply | null> {
    const view = await this.view(sessionId)
    if (view === null) return null
    const labels = view.locks.map(({ label }) => label)

    return { image: await this.image({ assetId: view.image.id, revision: view.headRevision }), kind: 'applied', locks: labels, text: locksText(labels) }
  }

  private async awaitJob(sessionId: string, jobId: string): Promise<DialogueReply> {
    const job = await this.waitForJob(jobId, Date.now() + this.options.timeoutMs)
    if (job === null) return this.error(sessionId, 'Обработка ещё идёт. Проверьте результат чуть позже.')
    const kind = jobKind(job)
    const image = WITH_IMAGE.has(kind) && job.image !== null ? await this.image(job.image) : null

    return { image, kind, locks: job.lockLabels ?? [], text: jobText(job) }
  }

  private async error(sessionId: string, text: string): Promise<DialogueReply> {
    const view = await this.view(sessionId)

    return { image: null, kind: 'error', locks: view?.locks.map(({ label }) => label) ?? [], text }
  }

  private async image({ assetId, revision }: { assetId: string, revision: number }): Promise<DialogueImage | null> {
    const asset = await this.buses.queryBus.execute<GetAssetQuery, AssetContent | null>(new GetAssetQuery(this.options.ownerId, assetId))

    return asset === null ? null : { bytes: asset.bytes, mime: asset.mime, revision }
  }

  private async view(sessionId: string): Promise<SessionView | null> {
    return this.buses.queryBus.execute<GetSessionQuery, SessionView | null>(new GetSessionQuery(this.options.ownerId, sessionId))
  }

  private async waitForJob(jobId: string, deadline: number): Promise<JobView | null> {
    const job = await this.buses.queryBus.execute<GetJobQuery, JobView | null>(new GetJobQuery(this.options.ownerId, jobId))
    if (job !== null && TERMINAL.has(job.status)) return job
    if (Date.now() > deadline) return null
    await setTimeout(this.options.pollMs ?? 500)

    return this.waitForJob(jobId, deadline)
  }
}
