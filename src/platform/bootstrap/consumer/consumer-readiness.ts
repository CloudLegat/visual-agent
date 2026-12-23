import type { DataSource } from 'typeorm'

import { setTimeout } from 'node:timers/promises'

import type { RabbitMQServer } from '@/platform/messaging/rabbitmq/rabbitmq-server'

const READINESS_TIMEOUT_MS = 2_500

export class ConsumerReadiness {
  private roundTrip: Promise<boolean> | undefined

  public constructor(
    private readonly database: DataSource,
    private readonly rabbitmq: RabbitMQServer,
  ) {}

  public async check(): Promise<boolean> {
    if (!this.rabbitmq.isReady) return false
    this.roundTrip ??= this.database.query<{ writable: boolean }[]>(`
      SELECT NOT pg_is_in_recovery() AND current_setting('transaction_read_only') = 'off' AS writable
    `).then(([row]) => row?.writable === true, () => false).finally(() => { this.roundTrip = undefined })

    const timeout = new AbortController()
    try {
      const writable = await Promise.race([
        this.roundTrip, setTimeout(READINESS_TIMEOUT_MS, false, { ref: false, signal: timeout.signal }),
      ])

      return writable && this.rabbitmq.isReady
    } finally {
      timeout.abort()
    }
  }
}
