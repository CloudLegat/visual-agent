import { createServer, type Server } from 'node:http'

import { type Registry } from '@prometheus-io/client'

export const createPrometheusMetricsHttpServer = async ({ port, ready, registry }: {
  port: number
  ready?: (() => Promise<boolean>) | undefined
  registry: Registry
}): Promise<Server> => {
  const server = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/ready' && ready !== undefined) {
      ready().then(
        (available) => response.writeHead(available ? 200 : 503).end(),
        () => response.writeHead(503).end(),
      ).catch(() => response.destroy())

      return
    }

    if (request.method !== 'GET' || request.url !== '/metrics') {
      response.writeHead(404).end()

      return
    }

    registry.metrics().then(
      (body) => response.writeHead(200, { 'Content-Type': registry.contentType }).end(body),
      () => response.writeHead(500).end(),
    ).catch(() => response.destroy())
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '0.0.0.0', () => {
      server.off('error', reject)
      resolve(server)
    })
  })
}
