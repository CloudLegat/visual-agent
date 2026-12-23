import type { CommandBus, QueryBus } from '@nestjs/cqrs'
import type { Result } from 'oxide.ts'

import { z } from 'zod'

import type { SubmitInstructionError, SubmitOutcome } from '@/modules/editing/application/commands/handlers/submit-instruction-command.handler'
import type { StartedSession } from '@/modules/editing/application/ports/editing-store.port'
import type { AssetContent, JobView, RevisionView, SessionView } from '@/modules/editing/application/ports/session-read.port'

import { StartSessionCommand } from '@/modules/editing/application/commands/start-session.command'
import { SubmitInstructionCommand } from '@/modules/editing/application/commands/submit-instruction.command'
import { ImageTooLargeError } from '@/modules/editing/application/errors/image-too-large.error'
import { InvalidInstructionError } from '@/modules/editing/application/errors/invalid-instruction.error'
import { JobInProgressError } from '@/modules/editing/application/errors/job-in-progress.error'
import { SessionNotFoundError } from '@/modules/editing/application/errors/session-not-found.error'
import { StaleRevisionError } from '@/modules/editing/application/errors/stale-revision.error'
import { GetAssetQuery } from '@/modules/editing/application/queries/get-asset.query'
import { GetJobQuery } from '@/modules/editing/application/queries/get-job.query'
import { GetRevisionsQuery } from '@/modules/editing/application/queries/get-revisions.query'
import { GetSessionQuery } from '@/modules/editing/application/queries/get-session.query'
import { CREATIVE_SIZES } from '@/modules/editing/domain/agent/creative-layout'

import type { WebGrant } from './web-access'

import { firstTurnText, lineage, presentJob, presentVersions } from './web.presenter'

export interface ApiFile {
  bytes: Buffer
  download: string | null
  mime: string
}

export interface ApiResponse {
  file?: ApiFile
  json?: object
  status: number
}

const MAX_MESSAGE_LENGTH = 1000
const TERMINAL = new Set(['failed', 'stale', 'succeeded'])

const messageBody = z.object({
  logo_id: z.uuid().optional(),
  request_id: z.uuid(),
  size: z.enum(CREATIVE_SIZES).optional(),
  style_ids: z.array(z.uuid()).min(1).max(3).optional(),
  text: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
  version: z.number().int().min(1).optional(),
})

const restoreBody = z.object({ request_id: z.uuid(), version: z.number().int().min(1) })

const fail = (status: number, error: string): ApiResponse => ({ json: { error }, status })

const submitErrors: [new (...args: never[]) => Error, ApiResponse][] = [
  [JobInProgressError, fail(409, 'busy')],
  [InvalidInstructionError, fail(400, 'invalid_message')],
  [SessionNotFoundError, fail(404, 'not_found')],
  [StaleRevisionError, fail(409, 'outdated')],
]

function submitFailure(error: SubmitInstructionError): ApiResponse {
  return submitErrors.find(([type]) => error instanceof type)?.[1] ?? fail(409, 'not_available')
}

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'))
  } catch {
    return null
  }
}

export class WebApi {
  private readonly active = new Map<string, string>()
  private readonly submitting = new Set<string>()

  public constructor(private readonly buses: { commandBus: CommandBus, queryBus: QueryBus }) {}

  public async upload({ bytes, grant }: { bytes: Buffer, grant: WebGrant }): Promise<ApiResponse> {
    const started = await this.buses.commandBus.execute<StartSessionCommand, Result<StartedSession, Error>>(
      new StartSessionCommand({ idempotencyKey: `web:upload:${crypto.randomUUID()}`, image: bytes, initial: { kind: 'none' }, ownerId: grant.ownerId }),
    )
    if (started.isErr()) return started.unwrapErr() instanceof ImageTooLargeError ? fail(413, 'too_large') : fail(415, 'unsupported')

    return { json: { id: started.unwrap().sessionId }, status: 201 }
  }

  public async message({ body, grant, sessionId }: { body: Buffer, grant: WebGrant, sessionId: string }): Promise<ApiResponse> {
    const parsed = messageBody.safeParse(parseJson(body))
    if (!parsed.success) return fail(400, 'invalid_message')

    return this.exclusive(grant, async () => {
      const view = await this.session(grant, sessionId)
      if (view === null) return fail(404, 'not_found')
      const text = await this.turnText({ grant, message: parsed.data, view })
      if (text === null) return fail(400, 'asset_missing')

      return this.submit({ grant, request: { expectedRevision: parsed.data.version, idempotencyKey: `web:${parsed.data.request_id}`, sessionId, text } })
    })
  }

  public async job({ grant, jobId }: { grant: WebGrant, jobId: string }): Promise<ApiResponse> {
    const job = await this.findJob(grant, jobId)

    return job === null ? fail(404, 'not_found') : { json: presentJob(job), status: 200 }
  }

  public async project({ grant, sessionId }: { grant: WebGrant, sessionId: string }): Promise<ApiResponse> {
    const [view, revisions] = await Promise.all([this.session(grant, sessionId), this.revisions(grant, sessionId)])
    if (view === null || revisions === null) return fail(404, 'not_found')

    return { json: { current: view.headRevision, pending_job: view.activeJob?.id ?? null, versions: presentVersions(revisions) }, status: 200 }
  }

  public async restore({ body, grant, sessionId }: { body: Buffer, grant: WebGrant, sessionId: string }): Promise<ApiResponse> {
    const parsed = restoreBody.safeParse(parseJson(body))
    if (!parsed.success) return fail(400, 'invalid_request')

    return this.exclusive(grant, async () => {
      const [view, revisions] = await Promise.all([this.session(grant, sessionId), this.revisions(grant, sessionId)])
      if (view === null || revisions === null) return fail(404, 'not_found')
      const path = lineage({ head: view.headRevision, revisions })
      const steps = path.indexOf(parsed.data.version)
      if (steps < 0) return fail(409, 'not_available')
      const failure = await this.rewind({ grant, path: path.slice(0, steps + 1), requestId: parsed.data.request_id, sessionId })

      return failure ?? this.project({ grant, sessionId })
    })
  }

  public async image({ download, grant, sessionId, version }: { download: boolean, grant: WebGrant, sessionId: string, version: number }): Promise<ApiResponse> {
    const revision = (await this.revisions(grant, sessionId))?.find(({ number }) => number === version)
    const asset = revision === undefined ? null : await this.buses.queryBus.execute<GetAssetQuery, AssetContent | null>(new GetAssetQuery(grant.ownerId, revision.imageAssetId))
    if (asset === null) return fail(404, 'not_found')
    const extension = asset.mime === 'image/png' ? 'png' : 'jpg'

    return { file: { bytes: asset.bytes, download: download ? `ad-creative-v${String(version - 1)}.${extension}` : null, mime: asset.mime }, status: 200 }
  }

  private async rewind({ grant, path, requestId, sessionId }: { grant: WebGrant, path: number[], requestId: string, sessionId: string }): Promise<ApiResponse | null> {
    for (const [step, revision] of path.slice(0, -1).entries()) {
      const undone = await this.buses.commandBus.execute<SubmitInstructionCommand, Result<SubmitOutcome, SubmitInstructionError>>(
        new SubmitInstructionCommand({ expectedRevision: revision, idempotencyKey: `web:${requestId}:${String(step)}`, ownerId: grant.ownerId, sessionId, text: 'отмени' }),
      )
      if (undone.isErr()) return submitFailure(undone.unwrapErr())
    }

    return null
  }

  private async submit({ grant, request }: { grant: WebGrant, request: { expectedRevision: number | undefined, idempotencyKey: string, sessionId: string, text: string } }): Promise<ApiResponse> {
    const submitted = await this.buses.commandBus.execute<SubmitInstructionCommand, Result<SubmitOutcome, SubmitInstructionError>>(
      new SubmitInstructionCommand({ ...request, ownerId: grant.ownerId }),
    )
    if (submitted.isErr()) return submitFailure(submitted.unwrapErr())
    const { jobId } = submitted.unwrap()
    this.active.set(grant.ownerId, jobId)

    return { json: { job_id: jobId }, status: 202 }
  }

  private async turnText({ grant, message, view }: { grant: WebGrant, message: z.infer<typeof messageBody>, view: SessionView }): Promise<string | null> {
    if (view.headRevision !== 1 || message.logo_id === undefined) return message.text
    const owned = await Promise.all([message.logo_id, ...message.style_ids ?? []].map(async (id) => this.session(grant, id)))
    if (owned.includes(null)) return null

    return firstTurnText({ logoId: message.logo_id, size: message.size, styleIds: message.style_ids ?? [], text: message.text })
  }

  private async exclusive(grant: WebGrant, action: () => Promise<ApiResponse>): Promise<ApiResponse> {
    if (this.submitting.has(grant.ownerId) || await this.busy(grant)) return fail(409, 'busy')
    this.submitting.add(grant.ownerId)
    try {
      return await action()
    } finally {
      this.submitting.delete(grant.ownerId)
    }
  }

  private async busy(grant: WebGrant): Promise<boolean> {
    const jobId = this.active.get(grant.ownerId)
    const job = jobId === undefined ? null : await this.findJob(grant, jobId)
    if (job !== null && !TERMINAL.has(job.status)) return true
    this.active.delete(grant.ownerId)

    return false
  }

  private async findJob(grant: WebGrant, jobId: string): Promise<JobView | null> {
    return this.buses.queryBus.execute<GetJobQuery, JobView | null>(new GetJobQuery(grant.ownerId, jobId))
  }

  private async session(grant: WebGrant, sessionId: string): Promise<SessionView | null> {
    return this.buses.queryBus.execute<GetSessionQuery, SessionView | null>(new GetSessionQuery(grant.ownerId, sessionId))
  }

  private async revisions(grant: WebGrant, sessionId: string): Promise<RevisionView[] | null> {
    return this.buses.queryBus.execute<GetRevisionsQuery, RevisionView[] | null>(new GetRevisionsQuery(grant.ownerId, sessionId))
  }
}
