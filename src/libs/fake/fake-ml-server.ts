import { createServer, type Server } from 'node:http'
import { setTimeout } from 'node:timers/promises'

import { solidPng } from './png'

interface EditBody {
  dx?: number
  operation: 'move' | 'remove' | 'segment'
}

const colors: Record<EditBody['operation'], [number, number, number]> = {
  move: [220, 40, 40],
  remove: [40, 40, 220],
  segment: [44, 220, 122],
}

export class FakeMlServer {
  public readonly operations: string[] = []
  public delayMs = 0
  public unavailable = 0
  private server: Server | undefined

  public get url(): string {
    const address = this.server?.address()
    if (typeof address !== 'object' || address === null) throw new Error('Fake ML server is not listening')

    return `http://127.0.0.1:${String(address.port)}`
  }

  public async close(): Promise<void> {
    const server = this.server
    if (server !== undefined) await new Promise<void>((resolve) => server.close(() => { resolve() }))
  }

  public async start(): Promise<void> {
    this.server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        void this.respond(JSON.parse(Buffer.concat(chunks).toString('utf8')) as EditBody).then(({ body, status }) => {
          response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
        })
      })
    })
    const server = this.server
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  }

  private async respond(body: EditBody): Promise<{ body: object, status: number }> {
    this.operations.push(body.operation)
    await setTimeout(this.delayMs)
    if (this.unavailable > 0) {
      this.unavailable -= 1

      return { body: { detail: 'GPU busy' }, status: 503 }
    }

    const shade = Math.abs(body.dx ?? 0) % 200
    const image = solidPng({ height: 24, rgb: colors[body.operation].map((channel) => Math.max(0, channel - shade)) as [number, number, number], width: 32 })

    return { body: { image_base64: image.toString('base64'), mask_base64: solidPng({ height: 24, rgb: [255, 255, 255], width: 32 }).toString('base64') }, status: 200 }
  }
}
