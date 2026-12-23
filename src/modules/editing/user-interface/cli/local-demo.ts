import type { CommandBus, QueryBus } from '@nestjs/cqrs'
import type { Result } from 'oxide.ts'

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'

import type { EditRequest } from '@/modules/editing/application/commands/request-edit.command'
import type { QueuedJob, StartedSession } from '@/modules/editing/application/ports/editing-store.port'
import type { AssetContent, AssetRef, JobView, SessionView } from '@/modules/editing/application/ports/session-read.port'
import type { MoveDirection } from '@/modules/editing/domain/move-offset'

import { RequestEditCommand } from '@/modules/editing/application/commands/request-edit.command'
import { StartSessionCommand } from '@/modules/editing/application/commands/start-session.command'
import { UndoRevisionCommand } from '@/modules/editing/application/commands/undo-revision.command'
import { GetAssetQuery } from '@/modules/editing/application/queries/get-asset.query'
import { GetJobQuery } from '@/modules/editing/application/queries/get-job.query'
import { GetSessionQuery } from '@/modules/editing/application/queries/get-session.query'

import { demoFailures, type DemoStep } from './demo-summary'

export interface DemoOptions {
  direction: MoveDirection
  image: string
  out: string
  timeoutMs: number
}

export interface DemoSummary {
  failures: string[]
  image: string
  out: string
  ownerId: string
  passed: boolean
  sessionId: string
  steps: DemoStep[]
}

const OWNER_ID = 'local:demo'
const TERMINAL = new Set(['failed', 'stale', 'succeeded'])

export class LocalDemo {
  private readonly steps: DemoStep[] = []
  private edits = 0
  private sessionId = ''

  public constructor(
    private readonly buses: { commandBus: CommandBus, queryBus: QueryBus },
    private readonly options: DemoOptions,
  ) {}

  public async run(): Promise<DemoSummary> {
    await mkdir(this.options.out, { recursive: true })
    try {
      await this.scenario()
    } catch (error) {
      this.steps.push({ error: error instanceof Error ? error.message : String(error), files: {}, headRevision: 0, ms: 0, name: 'aborted', status: 'error' })
    }

    const failures = demoFailures(this.steps)
    const summary = { failures, image: this.options.image, out: this.options.out, ownerId: OWNER_ID, passed: failures.length === 0, sessionId: this.sessionId, steps: this.steps }
    await writeFile(path.join(this.options.out, 'summary.json'), JSON.stringify(summary, null, 2))

    return summary
  }

  private async scenario(): Promise<void> {
    const original = await this.start()
    const edits: { edit: EditRequest, name: string }[] = [
      { edit: { operation: 'remove' }, name: 'remove' },
      { edit: { direction: this.options.direction, operation: 'move' }, name: `move-${this.options.direction}` },
    ]
    for (const { edit, name } of edits) {
      if (original.selection === null) this.skip([name, `undo-${name}`], 'no_selection')
      else await this.editAndUndo({ edit, name, original })
    }
  }

  private skip(names: string[], reason: string): void {
    for (const name of names) this.steps.push({ errorCode: reason, files: {}, headRevision: 0, ms: 0, name, status: 'skipped' })
  }

  private async start(): Promise<SessionView> {
    const started = Date.now()
    const image = await readFile(this.options.image)
    const result = await this.buses.commandBus.execute<StartSessionCommand, Result<StartedSession, Error>>(
      new StartSessionCommand({ idempotencyKey: `demo:${randomUUID()}`, image, ownerId: OWNER_ID }),
    )
    const queued = result.unwrap()
    this.sessionId = queued.sessionId
    const job = await this.waitForJob(queued.jobId ?? '')
    const view = await this.session()
    const files = {
      original: await this.export('01-original', view.image),
      ...(view.selection === null ? {} : await this.exportSelection('02-selection', view.selection)),
    }
    this.record({ files, job, ms: Date.now() - started, name: 'upload-and-select', view })

    return view
  }

  private async editAndUndo({ edit, name, original }: { edit: EditRequest, name: string, original: SessionView }): Promise<void> {
    const started = Date.now()
    const queued = await this.buses.commandBus.execute<RequestEditCommand, Result<QueuedJob, Error>>(new RequestEditCommand({
      edit, expectedRevision: original.headRevision, idempotencyKey: `demo:${randomUUID()}`, ownerId: OWNER_ID, sessionId: this.sessionId,
    }))
    const job = await this.waitForJob(queued.unwrap().jobId)
    const edited = await this.session()
    this.edits += 1
    const prefix = `${String(this.edits + 2).padStart(2, '0')}-${name}`
    const files = job.status === 'succeeded' ? { result: await this.export(prefix, edited.image) } : {}
    this.record({ files, job, ms: Date.now() - started, name, view: edited })
    if (job.status === 'succeeded') await this.undo({ name: `undo-${name}`, original, prefix })
    else this.skip([`undo-${name}`], `${name}_${job.status}`)
  }

  private async undo({ name, original, prefix }: { name: string, original: SessionView, prefix: string }): Promise<void> {
    const started = Date.now()
    const before = await this.session()
    const undone = await this.buses.commandBus.execute<UndoRevisionCommand, Result<number, Error>>(
      new UndoRevisionCommand({ expectedRevision: before.headRevision, ownerId: OWNER_ID, sessionId: this.sessionId }),
    )
    undone.unwrap()
    const view = await this.session()
    const files = { restored: await this.export(`${prefix}-undo`, view.image) }
    const checks = { restoresOriginalAsset: view.image.id === original.image.id, restoresOriginalRevision: view.headRevision === original.headRevision }
    this.steps.push({ checks, files, headRevision: view.headRevision, ms: Date.now() - started, name, status: 'succeeded' })
  }

  private record({ files, job, ms, name, view }: { files: Record<string, string>, job: JobView, ms: number, name: string, view: SessionView }): void {
    this.steps.push({ errorCode: job.errorCode, files, headRevision: view.headRevision, jobId: job.id, ms, name, status: job.status })
  }

  private async exportSelection(prefix: string, selection: NonNullable<SessionView['selection']>): Promise<Record<string, string>> {
    const overlay = selection.overlay === null ? {} : { overlay: await this.export(`${prefix}-overlay`, selection.overlay) }

    return { mask: await this.export(`${prefix}-mask`, selection.mask), ...overlay }
  }

  private async export(name: string, asset: AssetRef): Promise<string> {
    const content = await this.buses.queryBus.execute<GetAssetQuery, AssetContent | null>(new GetAssetQuery(OWNER_ID, asset.id))
    if (content === null) throw new Error(`Asset ${asset.id} is missing`)
    const file = `${name}.${content.mime.split('/')[1] ?? 'bin'}`
    await writeFile(path.join(this.options.out, file), content.bytes)

    return `${file} ${String(asset.width)}x${String(asset.height)} sha256:${createHash('sha256').update(content.bytes).digest('hex').slice(0, 16)}`
  }

  private async session(): Promise<SessionView> {
    const view = await this.buses.queryBus.execute<GetSessionQuery, SessionView | null>(new GetSessionQuery(OWNER_ID, this.sessionId))
    if (view === null) throw new Error(`Session ${this.sessionId} is missing`)

    return view
  }

  private async waitForJob(jobId: string, deadline = Date.now() + this.options.timeoutMs): Promise<JobView> {
    const job = await this.buses.queryBus.execute<GetJobQuery, JobView | null>(new GetJobQuery(OWNER_ID, jobId))
    if (job !== null && TERMINAL.has(job.status)) return job
    if (Date.now() > deadline) throw new Error(`Job ${jobId} did not finish in ${String(this.options.timeoutMs)} ms; is the consumer running?`)
    await setTimeout(500)

    return this.waitForJob(jobId, deadline)
  }
}
