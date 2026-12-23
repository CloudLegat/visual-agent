import 'reflect-metadata'

import type { INestApplicationContext, INestMicroservice } from '@nestjs/common'
import type { Result } from 'oxide.ts'
import type { DataSource } from 'typeorm'

import { randomUUID } from 'node:crypto'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'

import { NestApplicationContextOptions } from '@nestjs/common/interfaces/nest-application-context-options.interface'
import { NestFactory } from '@nestjs/core'
import { CommandBus, QueryBus } from '@nestjs/cqrs'

import type { RecoveryOutcome } from '@/modules/editing/application/commands/handlers/recover-jobs-command.handler'
import type { QueuedJob } from '@/modules/editing/application/ports/editing-store.port'
import type { JobView, SessionView } from '@/modules/editing/application/ports/session-read.port'

import { FakeMlServer } from '@/libs/fake/fake-ml-server'
import { solidPng } from '@/libs/fake/png'
import { RecoverJobsCommand } from '@/modules/editing/application/commands/recover-jobs.command'
import { RequestEditCommand } from '@/modules/editing/application/commands/request-edit.command'
import { StartSessionCommand } from '@/modules/editing/application/commands/start-session.command'
import { UndoRevisionCommand } from '@/modules/editing/application/commands/undo-revision.command'
import { GetJobQuery } from '@/modules/editing/application/queries/get-job.query'
import { GetSessionQuery } from '@/modules/editing/application/queries/get-session.query'
import { type OfflineSmokeReport, runOfflineSmoke } from '@/modules/editing/user-interface/telegram/offline/offline-smoke-runner'
import { CliModule } from '@/platform/bootstrap/cli/cli.module'
import { start as startConsumer } from '@/platform/bootstrap/consumer/bootstrap'
import { createMigrationDataSource } from '@/platform/database/migration-data-source'

const rabbitHost = process.env['TEST_RABBITMQ_HOST'] ?? 'rabbitmq'
const owner = 'local:integration'
const image = solidPng({ height: 48, rgb: [128, 128, 128], width: 64 })
const envs: NodeJS.ProcessEnv = {
  DB_DATABASE: 'visual',
  DB_HOST: process.env['TEST_DB_HOST'] ?? 'postgres',
  DB_PASSWORD: 'app-local',
  DB_PORT: '5432',
  DB_SSL: 'false',
  DB_USERNAME: 'visual_app',
  JOB_LEASE_MS: '10000',
  LOG_LEVEL: 'silent',
  METRICS_PORT: '0',
  ML_TIMEOUT_MS: '5000',
  RABBITMQ_CONSUMER_URL: `amqp://visual-consumer:consumer-local@${rabbitHost}:5672`,
  RABBITMQ_OUTBOX_URL: `amqp://visual-outbox:outbox-local@${rabbitHost}:5672`,
  RABBITMQ_TELEGRAM_URL: `amqp://visual-telegram:telegram-local@${rabbitHost}:5672`,
}
let ml: FakeMlServer
let owner_db: DataSource
let consumer: INestMicroservice
let cli: INestApplicationContext

jest.setTimeout(120_000)

const commands = (): CommandBus => cli.get(CommandBus)
const queries = (): QueryBus => cli.get(QueryBus)

async function session(sessionId: string): Promise<SessionView> {
  const view = await queries().execute<GetSessionQuery, SessionView | null>(new GetSessionQuery(owner, sessionId))
  if (view === null) throw new Error('session missing')

  return view
}

async function finished(jobId: string): Promise<JobView> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const job = await queries().execute<GetJobQuery, JobView | null>(new GetJobQuery(owner, jobId))
    if (job !== null && ['failed', 'stale', 'succeeded'].includes(job.status)) return job
    await setTimeout(100)
  }

  throw new Error(`job ${jobId} did not finish`)
}

async function upload(key = randomUUID()): Promise<QueuedJob> {
  const started = await commands().execute<StartSessionCommand, Result<QueuedJob, Error>>(new StartSessionCommand({ idempotencyKey: key, image, ownerId: owner }))

  return started.unwrap()
}

async function edit(sessionId: string, request: Omit<RequestEditCommand['request'], 'idempotencyKey' | 'ownerId' | 'sessionId'>): Promise<Result<QueuedJob, Error>> {
  return commands().execute(new RequestEditCommand({ ...request, idempotencyKey: randomUUID(), ownerId: owner, sessionId }))
}

beforeAll(async () => {
  ml = new FakeMlServer()
  await ml.start()
  owner_db = createMigrationDataSource({ ...envs, DB_PASSWORD: 'owner-local', DB_USERNAME: 'visual_owner' })
  await owner_db.initialize()
  await owner_db.runMigrations()
  consumer = await startConsumer({ ...envs, LOG_LEVEL: process.env['TEST_LOG_LEVEL'] ?? 'silent', ML_BASE_URL: ml.url })
  cli = await NestFactory.createApplicationContext(CliModule.forRootAsync({ envs }), Object.assign(new NestApplicationContextOptions(), { logger: false as const }))
})

afterAll(async () => {
  await Promise.all([cli?.close(), consumer?.close()])
  await Promise.all([owner_db?.destroy(), ml?.close()])
})

beforeEach(() => {
  ml.delayMs = 0
  ml.unavailable = 0
})

test('upload, select, remove, move, and undo through the real queue and database', async () => {
  const started = await upload()
  expect((await finished(started.jobId)).status).toBe('succeeded')
  const original = await session(started.sessionId)
  expect(original.selection?.overlay).not.toBeNull()

  const removed = (await edit(started.sessionId, { edit: { operation: 'remove' }, expectedRevision: 1 })).unwrap()
  expect((await finished(removed.jobId)).status).toBe('succeeded')
  expect(await session(started.sessionId)).toMatchObject({ canUndo: true, headRevision: 2, selection: null })

  expect((await commands().execute<UndoRevisionCommand, Result<number, Error>>(new UndoRevisionCommand({ expectedRevision: 2, ownerId: owner, sessionId: started.sessionId }))).unwrap()).toBe(1)
  const restored = await session(started.sessionId)
  expect(restored.image.id).toBe(original.image.id)
  expect(restored.selection?.mask.id).toBe(original.selection?.mask.id)

  const moved = (await edit(started.sessionId, { edit: { direction: 'right', operation: 'move' }, expectedRevision: 1 })).unwrap()
  expect((await finished(moved.jobId)).status).toBe('succeeded')
  expect(await session(started.sessionId)).toMatchObject({ headRevision: 3 })
  expect((await session(started.sessionId)).selection?.overlay).toBeNull()
})

test('a repeated upload or button press does not create a second job', async () => {
  const key = randomUUID()
  const first = await upload(key)
  const second = await upload(key)
  expect(second).toEqual({ ...first, created: false })
  await finished(first.jobId)

  const request = new RequestEditCommand({ edit: { operation: 'remove' }, idempotencyKey: 'button-1', ownerId: owner, sessionId: first.sessionId })
  const press = (await commands().execute<RequestEditCommand, Result<QueuedJob, Error>>(request)).unwrap()
  const replay = (await commands().execute<RequestEditCommand, Result<QueuedJob, Error>>(request)).unwrap()
  expect(replay).toEqual({ ...press, created: false })
  await finished(press.jobId)
})

test('undo during processing makes the in-flight result stale instead of overwriting the newer head', async () => {
  const started = await upload()
  await finished(started.jobId)
  const removed = (await edit(started.sessionId, { edit: { operation: 'remove' } })).unwrap()
  await finished(removed.jobId)
  ml.delayMs = 1500
  const segment = (await edit(started.sessionId, { edit: { operation: 'segment' }, expectedRevision: 2 })).unwrap()
  await setTimeout(800)
  ;(await commands().execute<UndoRevisionCommand, Result<number, Error>>(new UndoRevisionCommand({ ownerId: owner, sessionId: started.sessionId }))).unwrap()

  expect((await finished(segment.jobId)).status).toBe('stale')
  expect((await session(started.sessionId)).headRevision).toBe(1)
  expect((await edit(started.sessionId, { edit: { operation: 'remove' }, expectedRevision: 2 })).unwrapErr().name).toBe('StaleRevisionError')
})

test('an unavailable ML service is retried with backoff and the job completes', async () => {
  ml.unavailable = 1
  const started = await upload()

  expect(await finished(started.jobId)).toMatchObject({ attempts: 2, status: 'succeeded' })
})

test('a job whose worker died is recovered after its lease expires', async () => {
  const started = await upload()
  await finished(started.jobId)
  const removed = (await edit(started.sessionId, { edit: { operation: 'remove' } })).unwrap()
  await finished(removed.jobId)
  await owner_db.query(`
    UPDATE main.edit_jobs SET status = 'running', attempts = 1, lease_expires_at = now() - interval '1 second', finished_at = NULL WHERE id = $1
  `, [removed.jobId])

  const totals = await commands().execute<RecoverJobsCommand, Record<RecoveryOutcome, number>>(new RecoverJobsCommand())
  expect(totals.retry).toBeGreaterThanOrEqual(1)
  expect((await queries().execute<GetJobQuery, JobView | null>(new GetJobQuery(owner, removed.jobId)))?.status).toBe('queued')
})

test('revisions and assets are immutable', async () => {
  await expect(owner_db.query("UPDATE main.assets SET kind = 'mask'")).rejects.toThrow(/immutable/)
  await expect(owner_db.query('DELETE FROM main.revisions')).rejects.toThrow(/immutable/)
})

test('the Telegram adapter runs the full private-chat flow through the offline Bot API, repeatably', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'telegram-smoke-'))
  const imagePath = path.join(directory, 'photo.png')
  await writeFile(imagePath, image)
  const smoke = async (run: string): Promise<OfflineSmokeReport> => runOfflineSmoke({
    envs, gpu: { kind: 'skip-test-only' }, imagePath, out: path.join(directory, run), stepTimeoutMs: 20_000,
  })

  for (const result of [await smoke('first'), await smoke('second')]) {
    expect(result.steps.map(({ name }) => name)).toEqual([
      'start', 'upload-ack', 'selection', 'move-right', 'replayed-callback', 'other-user-button', 'remove', 'stale-button', 'undo-remove', 'undo-move',
    ])
    expect(Object.values(result.checks).every(Boolean)).toBe(true)
  }

  const deliveries = await owner_db.query<{ count: string }[]>("SELECT count(*) FROM main.telegram_deliveries WHERE outcome = 'sent'")
  expect(Number(deliveries[0]?.count)).toBeGreaterThanOrEqual(6)
})
