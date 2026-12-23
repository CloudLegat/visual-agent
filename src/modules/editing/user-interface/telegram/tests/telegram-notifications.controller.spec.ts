import type { CommandBus, QueryBus } from '@nestjs/cqrs'
import type { PinoLogger } from 'nestjs-pino'

import { RmqContext } from '@nestjs/microservices'
import { describe, expect, it } from 'vitest'

import type { RecordDeliveryCommand } from '@/modules/editing/application/commands/record-delivery.command'
import type { EditingMetricsPort } from '@/modules/editing/application/ports/editing-metrics.port'
import type { JobView, SessionView } from '@/modules/editing/application/ports/session-read.port'
import type { TelegramBotApiAdapter } from '@/modules/editing/infrastructure/telegram/telegram-bot-api.adapter'

import { GetAssetQuery } from '@/modules/editing/application/queries/get-asset.query'
import { GetJobQuery } from '@/modules/editing/application/queries/get-job.query'
import { GetSessionQuery } from '@/modules/editing/application/queries/get-session.query'
import { IsDeliveredQuery } from '@/modules/editing/application/queries/is-delivered.query'

import { TelegramNotificationsController } from '../telegram-notifications.controller'
import { TelegramSessionSender } from '../telegram-session-sender.service'

const SESSION_ID = '11111111-1111-4111-8111-111111111111'
const JOB_ID = '22222222-2222-4222-8222-222222222222'
const OWNER_ID = 'telegram:42'
const asset = { height: 1, id: 'image', mime: 'image/png', width: 1 } as const

interface World {
  delivered: Set<string>
  job: JobView | null
  sent: string[]
  version: number
}

function world(overrides: Partial<World> = {}): World {
  const job: JobView = {
    attempts: 1,
    errorCode: null,
    finishedVersion: 3, id: JOB_ID, image: null, lockLabels: null, operation: 'move', outcome: null, reply: null, resultRevision: 2, sessionId: SESSION_ID, status: 'succeeded',
  }

  return { delivered: new Set(), job, sent: [], version: 3, ...overrides }
}

function controller(state: World): TelegramNotificationsController {
  const view = (): SessionView => ({
    activeJob: null, canUndo: true, headRevision: 2, id: SESSION_ID, image: asset, locks: [], pendingQuestion: null, selection: null, version: state.version,
  })
  const answers = new Map<unknown, (query: never) => unknown>([
    [GetAssetQuery, () => ({ ...asset, bytes: Buffer.from('png') })],
    [GetJobQuery, (query: GetJobQuery) => (query.ownerId === OWNER_ID ? state.job : null)],
    [GetSessionQuery, view],
    [IsDeliveredQuery, (query: IsDeliveredQuery) => state.delivered.has(query.eventId)],
  ])
  const queryBus = {
    execute: async (query: object): Promise<unknown> => Promise.resolve(answers.get(query.constructor)?.(query as never)),
  } as unknown as QueryBus
  const commandBus = {
    execute: async ({ delivery }: RecordDeliveryCommand): Promise<void> => {
      state.delivered.add(delivery.eventId)
      await Promise.resolve()
    },
  } as unknown as CommandBus
  const api = {
    sendImage: async (_chat: number, { caption }: { caption: string }) => { state.sent.push(caption); await Promise.resolve() },
    sendText: async (_chat: number, { text }: { text: string }) => { state.sent.push(text); await Promise.resolve() },
  } as unknown as TelegramBotApiAdapter
  const metrics = { telegramUpdate: () => undefined } as unknown as EditingMetricsPort
  const logger = { error: () => undefined, info: () => undefined } as unknown as PinoLogger

  return new TelegramNotificationsController(commandBus, queryBus, new TelegramSessionSender(queryBus, api), metrics, logger)
}

function context(eventId: string): { acks: number, value: RmqContext } {
  const counter = { acks: 0 }
  const channel = { ack: () => { counter.acks += 1 }, nack: () => undefined }

  return Object.assign(counter, { value: new RmqContext([{ properties: { messageId: eventId } }, channel, 'job.finished']) })
}

const payload = { jobId: JOB_ID, ownerId: OWNER_ID, sessionId: SESSION_ID }

describe('TelegramNotificationsController', () => {
  it('sends the exact result once and acknowledges a redelivered event without sending again', async () => {
    const state = world()
    const subject = controller(state)
    const first = context('event-1')
    await subject.handle(payload, first.value)
    await subject.handle(payload, first.value)

    expect(state.sent).toHaveLength(1)
    expect(first.acks).toBe(2)
  })

  it('suppresses a result that was superseded by a later undo', async () => {
    const state = world({ version: 4 })
    await controller(state).handle(payload, context('event-2').value)

    expect(state.sent).toEqual([])
    expect(state.delivered.has('event-2')).toBe(true)
  })

  it('sends nothing for a job that belongs to another owner or session', async () => {
    const state = world()
    await controller(state).handle({ ...payload, ownerId: 'telegram:43' }, context('event-3').value)
    await controller(state).handle({ ...payload, sessionId: '33333333-3333-4333-8333-333333333333' }, context('event-4').value)

    expect(state.sent).toEqual([])
  })
})
