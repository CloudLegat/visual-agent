import { beforeEach, describe, expect, it } from 'vitest'

import type { AgentRuntimePort } from '@/modules/editing/application/ports/agent-runtime.port'
import type { ClaimedJob } from '@/modules/editing/application/ports/editing-store.port'
import type { ImageCodecPort } from '@/modules/editing/application/ports/image-codec.port'
import type { LibraryPort } from '@/modules/editing/application/ports/library.port'

import { FakeEditingStore } from '@/libs/fake/fake-editing-store'
import { FakeMlEdit } from '@/libs/fake/fake-ml-edit'
import { AgentTurnRunner } from '@/modules/editing/application/agent/agent-turn-runner'
import { ProcessEditJobCommandHandler } from '@/modules/editing/application/commands/handlers/process-edit-job-command.handler'
import { ProcessEditJobCommand } from '@/modules/editing/application/commands/process-edit-job.command'
import { MlRejectedError } from '@/modules/editing/application/errors/ml-rejected.error'
import { MlUnavailableError } from '@/modules/editing/application/errors/ml-unavailable.error'

function claimed(store: FakeEditingStore): ClaimedJob {
  if (store.claimed === null) throw new Error('No claimed job')

  return store.claimed
}

describe('ProcessEditJobCommandHandler', () => {
  let store: FakeEditingStore
  let ml: FakeMlEdit
  let handler: ProcessEditJobCommandHandler
  const command = new ProcessEditJobCommand({ attempt: 1, jobId: '00000000-0000-4000-8000-000000000001' })

  beforeEach(() => {
    store = new FakeEditingStore()
    ml = new FakeMlEdit()
    handler = new ProcessEditJobCommandHandler(store, ml, { agentLeaseMs: 60_000, jobLeaseMs: 60_000, jobMaxAttempts: 2, stuckJobMs: 60_000 }, new AgentTurnRunner({} as LibraryPort, {} as AgentRuntimePort, {} as ImageCodecPort, { planTimeoutMs: 1, renderTimeoutMs: 1, turnBudgetMs: 1 }))
  })

  it('stores a selection for a segment job', async () => {
    expect(await handler.execute(command)).toEqual({ operation: 'segment', outcome: 'succeeded' })
    expect(store.uow.effects).toEqual(['selection'])
  })

  it('acks a redelivery that lost the claim without calling ML', async () => {
    store.claimed = null

    expect((await handler.execute(command)).outcome).toBe('duplicate')
    expect(ml.requests).toHaveLength(0)
  })

  it('skips ML and marks the job stale when the session changed before the claim', async () => {
    store.claimed = { ...claimed(store), sessionVersion: 2 }

    expect((await handler.execute(command)).outcome).toBe('stale')
    expect(ml.requests).toHaveLength(0)
    expect(store.uow.effects).toEqual(['stale'])
  })

  it('does not apply a result when the session changed while ML was running', async () => {
    store.uow = Object.assign(store.uow, { session: { ...store.uow.session, version: 2 } })

    expect((await handler.execute(command)).outcome).toBe('stale')
    expect(store.uow.effects).toEqual(['stale'])
  })

  it('retries an unavailable ML service with backoff, then fails after the last attempt', async () => {
    ml.failure = new MlUnavailableError('unreachable', 'connection refused')

    expect((await handler.execute(command)).outcome).toBe('retry')
    store.uow = Object.assign(store.uow, { effects: [], job: { ...store.uow.job, attempts: 2 } })
    store.claimed = { ...claimed(store), attempts: 2 }

    expect((await handler.execute(command)).outcome).toBe('failed')
    expect(store.uow.effects).toEqual(['failed:unreachable'])
  })

  it('fails a rejected edit without retrying', async () => {
    ml.failure = new MlRejectedError('move_clips', 'Move would clip the object')

    expect((await handler.execute(command)).outcome).toBe('failed')
    expect(store.uow.effects).toEqual(['failed:move_clips'])
  })

  it('rejects ML output that is not a PNG pair', async () => {
    ml.output = { image: Buffer.from('not a png'), mask: ml.output.mask }

    expect((await handler.execute(command)).outcome).toBe('failed')
    expect(store.uow.effects).toEqual(['failed:invalid_output'])
  })
})
