import 'reflect-metadata'

import type { INestApplicationContext, INestMicroservice } from '@nestjs/common'
import type { DataSource } from 'typeorm'

import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'

import { NestApplicationContextOptions } from '@nestjs/common/interfaces/nest-application-context-options.interface'
import { NestFactory } from '@nestjs/core'
import { CommandBus, QueryBus } from '@nestjs/cqrs'
import { type Result } from 'oxide.ts'

import type { SubmitOutcome } from '@/modules/editing/application/commands/handlers/submit-instruction-command.handler'
import type { QueuedJob } from '@/modules/editing/application/ports/editing-store.port'
import type { SessionView } from '@/modules/editing/application/ports/session-read.port'

import { FakeAgentRuntimeServer } from '@/libs/fake/fake-agent-runtime-server'
import { RequestEditCommand } from '@/modules/editing/application/commands/request-edit.command'
import { SubmitInstructionCommand } from '@/modules/editing/application/commands/submit-instruction.command'
import { UndoRevisionCommand } from '@/modules/editing/application/commands/undo-revision.command'
import { LockedSessionError } from '@/modules/editing/application/errors/locked-session.error'
import { LockedUndoError } from '@/modules/editing/application/errors/locked-undo.error'
import { GetSessionQuery } from '@/modules/editing/application/queries/get-session.query'
import { LibraryAdapter } from '@/modules/editing/infrastructure/database/library.adapter'
import { AgentDialogue, type DialogueReply } from '@/modules/editing/user-interface/agent/agent-dialogue'
import { DEFAULT_SCRIPT, parseScriptedTurn } from '@/modules/editing/user-interface/agent/dialogue-script'
import { runMcpSmoke } from '@/modules/editing/user-interface/mcp/mcp-smoke-runner'
import { runOfflineSmoke } from '@/modules/editing/user-interface/telegram/offline/offline-smoke-runner'
import { CliModule } from '@/platform/bootstrap/cli/cli.module'
import { start as startConsumer } from '@/platform/bootstrap/consumer/bootstrap'
import { createMigrationDataSource } from '@/platform/database/migration-data-source'

const rabbitHost = process.env['TEST_RABBITMQ_HOST'] ?? 'rabbitmq'
const photo = path.resolve('artifacts/photos/cat.jpeg')
const envs: NodeJS.ProcessEnv = {
  AGENT_LEASE_MS: '240000',
  AGENT_PLAN_TIMEOUT_MS: '30000',
  AGENT_RENDER_TIMEOUT_MS: '30000',
  AGENT_TURN_BUDGET_MS: '120000',
  DB_DATABASE: 'visual',
  DB_HOST: process.env['TEST_DB_HOST'] ?? 'postgres',
  DB_PASSWORD: 'app-local',
  DB_PORT: '5432',
  DB_SSL: 'false',
  DB_USERNAME: 'visual_app',
  LOG_LEVEL: 'silent',
  METRICS_PORT: '0',
  RABBITMQ_CONSUMER_URL: `amqp://visual-consumer:consumer-local@${rabbitHost}:5672`,
  RABBITMQ_OUTBOX_URL: `amqp://visual-outbox:outbox-local@${rabbitHost}:5672`,
  RABBITMQ_TELEGRAM_URL: `amqp://visual-telegram:telegram-local@${rabbitHost}:5672`,
}
let runtime: FakeAgentRuntimeServer
let ownerDb: DataSource
let consumer: INestMicroservice
let cli: INestApplicationContext

jest.setTimeout(900_000)

function dialogue(ownerId = `local:t${randomUUID().slice(0, 8)}`): AgentDialogue {
  return new AgentDialogue({ commandBus: cli.get(CommandBus), queryBus: cli.get(QueryBus) }, { ownerId, pollMs: 100, timeoutMs: 180_000 })
}

async function open(chat: AgentDialogue, instruction?: string): Promise<{ reply: DialogueReply | null, sessionId: string }> {
  return (await chat.open({ idempotencyKey: randomUUID(), image: await readFile(photo), instruction })).unwrap()
}

async function say(chat: AgentDialogue, { sessionId, text }: { sessionId: string, text: string }): Promise<DialogueReply> {
  return chat.say({ idempotencyKey: randomUUID(), sessionId, text })
}

async function view(ownerId: string, sessionId: string): Promise<SessionView> {
  const found = await cli.get(QueryBus).execute<GetSessionQuery, SessionView | null>(new GetSessionQuery(ownerId, sessionId))
  if (found === null) throw new Error('session missing')

  return found
}

beforeAll(async () => {
  runtime = new FakeAgentRuntimeServer()
  await runtime.start()
  envs['AGENT_RUNTIME_URL'] = runtime.url
  ownerDb = createMigrationDataSource({ ...envs, DB_PASSWORD: 'owner-local', DB_USERNAME: 'visual_owner' })
  await ownerDb.initialize()
  await ownerDb.runMigrations()
  consumer = await startConsumer({ ...envs, LOG_LEVEL: process.env['TEST_LOG_LEVEL'] ?? 'silent' })
  cli = await NestFactory.createApplicationContext(CliModule.forRootAsync({ envs }), Object.assign(new NestApplicationContextOptions(), { logger: false as const }))
})

afterAll(async () => {
  await Promise.all([cli?.close(), consumer?.close()])
  await Promise.all([ownerDb?.destroy(), runtime?.close()])
})

beforeEach(() => {
  runtime.busy = 0
  runtime.renderDelayMs = 0
})

test('a natural dialogue on a real photo: lock, refusals that keep the good image, unlock, edit, answer, undo', async () => {
  const ownerId = 'local:dialogue'
  const chat = dialogue(ownerId)
  runtime.busy = 1
  const opened = await open(chat, 'закрепи кота')
  expect(opened.reply).toMatchObject({ kind: 'applied', locks: ['кота'] })
  expect(opened.reply?.text).toContain('закрепил')
  const sent = runtime.plans.at(-1)?.image
  expect(Math.max(sent?.width ?? 0, sent?.height ?? 0)).toBe(1024)
  const sessionId = opened.sessionId

  const renders = runtime.renders.length
  expect(await say(chat, { sessionId, text: 'убери кота' })).toMatchObject({ kind: 'refused', text: expect.stringContaining('закреплён') as unknown })
  expect(runtime.renders).toHaveLength(renders)

  expect(await say(chat, { sessionId, text: 'сдвинь вандала вправо' })).toMatchObject({ kind: 'refused', text: expect.stringContaining('закреплённую') as unknown })
  expect(await say(chat, { sessionId, text: 'хитрый план' })).toMatchObject({ kind: 'refused', locks: ['кота'] })
  expect((await view(ownerId, sessionId)).headRevision).toBe(1)

  expect(await say(chat, { sessionId, text: 'разблокируй кота' })).toMatchObject({ kind: 'unlocked', locks: [] })
  const removed = await say(chat, { sessionId, text: 'убери кота' })
  expect(removed).toMatchObject({ kind: 'applied', text: '✅ Готово: убрал «кота».' })
  expect(removed.image?.revision).toBe(2)

  expect(await say(chat, { sessionId, text: 'сдвинь призрака вправо' })).toMatchObject({ kind: 'refused', text: expect.stringContaining('без заметных изменений') as unknown })
  const before = await view(ownerId, sessionId)
  expect(await say(chat, { sessionId, text: 'что на фото?' })).toMatchObject({ image: null, kind: 'answered', text: '💬 На фото кот на светлом фоне.' })
  expect((await view(ownerId, sessionId)).version).toBe(before.version)

  expect(await say(chat, { sessionId, text: 'отмени' })).toMatchObject({ image: { revision: 1 }, kind: 'undone' })
})

test('ambiguity gets exactly one clarification, and generation needs an explicit request', async () => {
  const chat = dialogue()
  const { sessionId } = await open(chat)
  expect(await say(chat, { sessionId, text: 'сделай красиво' })).toMatchObject({ kind: 'clarify', text: '❓ Что именно сделать?' })
  expect(await say(chat, { sessionId, text: 'убери кота' })).toMatchObject({ kind: 'applied' })
  expect(runtime.plans.at(-1)?.context).toContain('уточняющий вопрос')

  expect(await say(chat, { sessionId, text: 'сделай красиво' })).toMatchObject({ kind: 'clarify' })
  expect(await say(chat, { sessionId, text: 'ну просто красиво' })).toMatchObject({ kind: 'refused', text: expect.stringContaining('Так и не понял') as unknown })
  expect(await say(chat, { sessionId, text: 'сделай тайком' })).toMatchObject({ kind: 'refused', text: expect.stringContaining('надёжный план') as unknown })
  expect(await say(chat, { sessionId, text: 'нарисуй тайком дракона' })).toMatchObject({ kind: 'applied', text: expect.stringContaining('заменил') as unknown })
})

test('undo while a turn is rendering makes that turn stale', async () => {
  const chat = dialogue()
  const { sessionId } = await open(chat, 'убери кота')
  runtime.renderDelayMs = 1500
  const pending = say(chat, { sessionId, text: 'сдвинь кота вправо' })
  await setTimeout(700)
  expect(await say(chat, { sessionId, text: 'отмени' })).toMatchObject({ kind: 'undone' })
  expect(await pending).toMatchObject({ kind: 'stale' })
})

test('locks stay bound to their image: buttons, undo, replays and late replies cannot get around them', async () => {
  const ownerId = `local:l${randomUUID().slice(0, 8)}`
  const chat = dialogue(ownerId)
  const { sessionId } = await open(chat)
  const bus = cli.get(CommandBus)
  expect(await say(chat, { sessionId, text: 'сдвинь кота вправо' })).toMatchObject({ image: { revision: 2 }, kind: 'applied' })
  expect(await say(chat, { sessionId, text: 'закрепи кота' })).toMatchObject({ kind: 'applied', locks: ['кота'] })

  const button = await bus.execute<RequestEditCommand, Result<QueuedJob, Error>>(new RequestEditCommand({
    edit: { operation: 'remove' }, expectedRevision: 2, idempotencyKey: randomUUID(), ownerId, sessionId,
  }))
  expect(button.unwrapErr()).toBeInstanceOf(LockedSessionError)
  const undoButton = await bus.execute<UndoRevisionCommand, Result<number, Error>>(new UndoRevisionCommand({ expectedRevision: 2, ownerId, sessionId }))
  expect(undoButton.unwrapErr()).toBeInstanceOf(LockedUndoError)
  expect(await say(chat, { sessionId, text: 'отмени' })).toMatchObject({ image: null, kind: 'error', locks: ['кота'], text: expect.stringContaining('разблокируй кота') as unknown })
  expect((await view(ownerId, sessionId)).headRevision).toBe(2)

  const unlockKey = randomUUID()
  expect(await chat.say({ idempotencyKey: unlockKey, sessionId, text: 'разблокируй кота' })).toMatchObject({ kind: 'unlocked', locks: [] })
  const undoKey = `tg-msg:1:${randomUUID()}`
  const submit = async (idempotencyKey: string, text: string): Promise<SubmitOutcome> =>
    (await bus.execute<SubmitInstructionCommand, Result<SubmitOutcome, Error>>(new SubmitInstructionCommand({ idempotencyKey, ownerId, sessionId, text }))).unwrap()
  expect(await submit(undoKey, 'отмени')).toMatchObject({ kind: 'undone', replayed: false, revision: 1 })
  expect(await submit(undoKey, 'отмени')).toMatchObject({ kind: 'undone', replayed: true, revision: 1 })
  expect(await submit(unlockKey, 'разблокируй кота')).toMatchObject({ kind: 'unlocked', labels: ['кота'], replayed: true })
  expect((await view(ownerId, sessionId)).headRevision).toBe(1)

  const editKey = randomUUID()
  const edited = await chat.say({ idempotencyKey: editKey, sessionId, text: 'убери кота' })
  expect(edited).toMatchObject({ image: { revision: 3 }, kind: 'applied' })
  expect(await say(chat, { sessionId, text: 'отмени' })).toMatchObject({ image: { revision: 1 }, kind: 'undone' })
  const late = await chat.say({ idempotencyKey: editKey, sessionId, text: 'убери кота' })
  expect(late).toMatchObject({ image: { revision: 3 }, kind: 'applied', text: edited.text })
  expect(late.image?.bytes.equals(edited.image?.bytes ?? Buffer.alloc(0))).toBe(true)
})

test('the same dialogue runs through the offline Telegram adapter and the MCP stdio server', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'agent-smoke-'))
  const telegram = await runOfflineSmoke({
    envs, gpu: { kind: 'skip-test-only' }, imagePath: photo, out: path.join(directory, 'telegram'),
    scenario: { kind: 'dialogue', script: DEFAULT_SCRIPT }, stepTimeoutMs: 180_000,
  })
  expect(telegram.problems).toEqual([])
  expect(Object.keys(telegram.checks)).toHaveLength(DEFAULT_SCRIPT.length)

  const mcpEnv = Object.fromEntries(Object.entries({ ...process.env, ...envs, MCP_IMAGE_ROOT: path.resolve('artifacts'), TS_NODE_COMPILER_OPTIONS: '{"module":"commonjs","moduleResolution":"node10"}', TS_NODE_TRANSPILE_ONLY: 'true' })
    .flatMap(([key, value]) => value === undefined ? [] : [[key, value]]))
  const mcp = await runMcpSmoke({
    env: mcpEnv, image: 'photos/cat.jpeg', out: path.join(directory, 'mcp'),
    requestTimeoutMs: 300_000, script: [...DEFAULT_SCRIPT, parseScriptedTurn('refused: сдвинь вандала вправо')], server: { args: ['-r', 'ts-node/register', '-r', 'tsconfig-paths/register', 'src/mcp.ts'], command: 'node' },
  })
  expect(mcp.problems).toEqual([])
  expect(Object.values(mcp.checks).every(Boolean)).toBe(true)
  expect(Object.keys(mcp.checks)).toHaveLength(DEFAULT_SCRIPT.length + 2)

  const strict = await runMcpSmoke({
    env: mcpEnv, image: 'photos/cat.jpeg', out: path.join(directory, 'mcp-strict'),
    requestTimeoutMs: 300_000, script: [parseScriptedTurn('edited: сдвинь призрака вправо'), parseScriptedTurn('answered: сделай красиво')], server: { args: ['-r', 'ts-node/register', '-r', 'tsconfig-paths/register', 'src/mcp.ts'], command: 'node' },
  })
  expect(strict.checks).toMatchObject({ 'turn-01-edited': false, 'turn-02-answered': false })
})

test('object lookup isolates owners before exact, description and nearest-neighbour search', async () => {
  const owner = 'local:memory'
  const other = 'local:outsider'
  const { sessionId } = await open(dialogue(owner), 'закрепи кота')
  const library = new LibraryAdapter(ownerDb)
  const vector = Array.from({ length: 512 }, (_, position) => position === 0 ? 1 : 0)
  await ownerDb.query(`
    INSERT INTO main.named_objects(job_id,owner_id,label,subject,description,crop,mask,embedding)
    SELECT id,owner_id,'Musya','cat','striped','crop','mask',$2::vector
    FROM main.edit_jobs WHERE session_id=$1
  `, [sessionId, JSON.stringify(vector)])
  expect(await library.search(owner, { text: 'musya', vector: null })).toHaveLength(1)
  expect(await library.search(owner, { text: 'striped', vector })).toMatchObject([{ label: 'Musya', score: 1 }])
  expect(await library.search(other, { text: 'Musya', vector: null })).toEqual([])
  expect(await library.search(other, { text: 'striped', vector })).toEqual([])
  expect(await library.search(other, { text: '', vector })).toEqual([])
  expect(await library.original(other, sessionId)).toBeNull()
})
