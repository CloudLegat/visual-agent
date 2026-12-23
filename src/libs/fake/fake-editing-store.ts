import type {
  AgentTurnRecord,
  ClaimedJob,
  EditingStorePort,
  JobFailure,
  JobState,
  JobUnitOfWork,
  SessionUnitOfWork,
  StartedSession,
} from '@/modules/editing/application/ports/editing-store.port'
import type { EditSessionState } from '@/modules/editing/domain/edit-session'

import { solidPng } from './png'

class FakeJobUnitOfWork implements JobUnitOfWork {
  public readonly effects: string[] = []

  public constructor(public readonly job: JobState, public readonly session: EditSessionState) {}

  public applyRevision(): Promise<number> {
    this.effects.push('revision')

    return Promise.resolve(this.session.headRevision + 1)
  }

  public applySelection(): Promise<void> {
    this.effects.push('selection')

    return Promise.resolve()
  }

  public fail(failure: JobFailure): Promise<void> {
    this.effects.push(`failed:${failure.code}`)

    return Promise.resolve()
  }

  public finishTurn(record: AgentTurnRecord): Promise<void> {
    this.effects.push(`turn:${record.outcome}`)

    return Promise.resolve()
  }

  public markStale(): Promise<void> {
    this.effects.push('stale')

    return Promise.resolve()
  }

  public republish(): Promise<void> {
    this.effects.push('republish')

    return Promise.resolve()
  }

  public retry({ delayMs }: { delayMs: number }): Promise<void> {
    this.effects.push(`retry:${String(delayMs)}`)

    return Promise.resolve()
  }
}

export class FakeEditingStore implements EditingStorePort {
  public claimed: ClaimedJob | null = {
    agent: null, attempts: 1, baseVersion: 1, dx: null, dy: null, id: 'job', image: solidPng({ height: 2, rgb: [0, 0, 0], width: 2 }), mask: null, operation: 'segment', sessionVersion: 1,
  }

  public uow = new FakeJobUnitOfWork(
    { attempts: 1, baseRevision: 1, baseVersion: 1, id: 'job', leaseExpired: false, operation: 'segment', ownerId: 'local:test', sessionId: 'session', status: 'running', stuck: false },
    { activeJobId: 'job', focus: null, headParent: null, headRevision: 1, id: 'session', locks: [], notifyRoute: null, ownerId: 'local:test', pending: null, selection: null, version: 1 },
  )

  public claimJob(): Promise<ClaimedJob | null> {
    return Promise.resolve(this.claimed)
  }

  public async inJob<T>(_jobId: string, work: (uow: JobUnitOfWork) => Promise<T>): Promise<T | null> {
    return work(this.uow)
  }

  public inSession<T>(_key: unknown, _work: (uow: SessionUnitOfWork) => Promise<T>): Promise<T | null> {
    return Promise.resolve(null)
  }

  public recoverableJobs(): Promise<string[]> {
    return Promise.resolve([])
  }

  public startSession(): Promise<StartedSession> {
    return Promise.resolve({ created: true, jobId: 'job', sessionId: 'session' })
  }
}
