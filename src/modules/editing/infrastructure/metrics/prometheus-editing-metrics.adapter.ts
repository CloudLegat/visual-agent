import { Injectable } from '@nestjs/common'
import { Counter, Histogram } from '@prometheus-io/client'

import type { EditingMetricsPort, JobOutcome, MlOutcome } from '@/modules/editing/application/ports/editing-metrics.port'
import type { EditOperation } from '@/modules/editing/domain/edit-session'

import { PrometheusMetrics } from '@/platform/metrics/prometheus/prometheus-metrics.module'

type TelegramKind = Parameters<EditingMetricsPort['telegramUpdate']>[0]

@Injectable()
export class PrometheusEditingMetricsAdapter implements EditingMetricsPort {
  private readonly jobs: Counter<'operation' | 'outcome'>
  private readonly ml: Histogram<'outcome'>
  private readonly outboxFailures: Counter
  private readonly outboxSent: Counter
  private readonly telegram: Counter<'kind'>

  public constructor(metrics: PrometheusMetrics) {
    const registers = [metrics.registry]
    this.jobs = new Counter({ help: 'Edit job deliveries by operation and outcome', labelNames: ['operation', 'outcome'], name: 'visual_edit_jobs_total', registers })
    this.ml = new Histogram({
      buckets: [0.25, 0.5, 1, 2, 5, 10, 30, 60, 120, 300],
      help: 'ML edit request duration by outcome',
      labelNames: ['outcome'],
      name: 'visual_ml_request_seconds',
      registers,
    })
    this.outboxFailures = new Counter({ help: 'Outbox relay passes that failed', name: 'visual_outbox_relay_pass_failures_total', registers })
    this.outboxSent = new Counter({ help: 'Outbox events confirmed by RabbitMQ', name: 'visual_outbox_relay_published_total', registers })
    this.telegram = new Counter({ help: 'Telegram updates and notifications by kind', labelNames: ['kind'], name: 'visual_telegram_events_total', registers })
  }

  public jobProcessed(operation: EditOperation | 'unknown', outcome: JobOutcome): void {
    this.jobs.inc({ operation, outcome })
  }

  public outboxPassFailed(): void {
    this.outboxFailures.inc()
  }

  public outboxPublished(count: number): void {
    this.outboxSent.inc(count)
  }

  public startMlTimer(): (outcome: MlOutcome) => void {
    const started = performance.now()

    return (outcome) => {
      this.ml.observe({ outcome }, (performance.now() - started) / 1000)
    }
  }

  public telegramUpdate(kind: TelegramKind): void {
    this.telegram.inc({ kind })
  }
}
