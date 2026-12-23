import type { OnApplicationShutdown } from '@nestjs/common'
import type { Server } from 'node:http'

import { Injectable, Module } from '@nestjs/common'
import { collectDefaultMetrics, Registry } from '@prometheus-io/client'

import { createPrometheusMetricsHttpServer } from './prometheus-metrics-server'

@Injectable()
export class PrometheusMetrics implements OnApplicationShutdown {
  public readonly registry = new Registry()
  private server: Server | undefined

  public async start(port: number, ready?: () => Promise<boolean>): Promise<number> {
    collectDefaultMetrics({ register: this.registry })
    this.server = await createPrometheusMetricsHttpServer({ port, ready, registry: this.registry })
    const address = this.server.address()

    return typeof address === 'object' && address !== null ? address.port : port
  }

  public async onApplicationShutdown(): Promise<void> {
    const server = this.server
    if (server === undefined) return
    await new Promise<void>((resolve) => server.close(() => { resolve() }))
  }
}

@Module({ exports: [PrometheusMetrics], providers: [PrometheusMetrics] })
export class PrometheusMetricsModule {}
