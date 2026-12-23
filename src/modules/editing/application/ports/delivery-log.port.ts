export const DELIVERY_LOG_PORT = Symbol('DELIVERY_LOG_PORT')

export type DeliveryOutcome = 'sent' | 'skipped' | 'superseded'

export interface DeliveryLogPort {
  isRecorded(eventId: string): Promise<boolean>
  record(delivery: { eventId: string, jobId: string, outcome: DeliveryOutcome }): Promise<void>
}
