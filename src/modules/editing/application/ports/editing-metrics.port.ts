import type { EditOperation } from '@/modules/editing/domain/edit-session'

export const EDITING_METRICS_PORT = Symbol('EDITING_METRICS_PORT')

export type JobOutcome = 'duplicate' | 'failed' | 'retry' | 'stale' | 'succeeded'

export type MlOutcome = 'ok' | 'rejected' | 'unavailable'

export interface EditingMetricsPort {
  jobProcessed(operation: EditOperation | 'unknown', outcome: JobOutcome): void
  startMlTimer(): (outcome: MlOutcome) => void
  outboxPassFailed(): void
  outboxPublished(count: number): void
  telegramUpdate(kind: 'callback' | 'duplicate' | 'error' | 'ignored' | 'message' | 'notification' | 'superseded'): void
}
