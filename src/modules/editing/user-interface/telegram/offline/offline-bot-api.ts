import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { setTimeout } from 'node:timers/promises'

export interface RecordedCall {
  body: Record<string, unknown>
  file?: Buffer
  method: string
}

interface Route {
  method: string
  token: string
}

const methodPattern = /^\/bot([^/]+)\/(\w+)$/
const filePattern = /^\/file\/bot([^/]+)\/files\/(.+)$/

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)

  return Buffer.concat(chunks)
}

interface FormPart {
  file?: Buffer
  name: string
  value?: string
}

function parsePart(part: Buffer): FormPart | undefined {
  const split = part.indexOf('\r\n\r\n')
  const headers = part.subarray(0, split).toString('utf8')
  const name = /name="([^"]+)"/.exec(headers)?.[1]
  if (split < 0 || name === undefined) return undefined
  const content = part.subarray(split + 4, part.length - 2)

  return headers.includes('filename=') ? { file: content, name } : { name, value: content.toString('utf8') }
}

function multipartParts(raw: Buffer, contentType: string): FormPart[] {
  const boundary = Buffer.from(`--${/boundary=([^;]+)/.exec(contentType)?.[1] ?? ''}`)
  const offsets: number[] = []
  for (let start = raw.indexOf(boundary); start >= 0; start = raw.indexOf(boundary, start + boundary.length)) offsets.push(start)

  return offsets.slice(0, -1).flatMap((start, index) => parsePart(raw.subarray(start + boundary.length + 2, offsets[index + 1])) ?? [])
}

function parseForm(raw: Buffer, contentType: string): { body: Record<string, unknown>, file?: Buffer } {
  const parts = multipartParts(raw, contentType)
  const body = Object.fromEntries(parts.flatMap(({ name, value }) => value === undefined ? [] : [[name, value]]))
  const file = parts.find((part) => part.file !== undefined)?.file

  return file === undefined ? { body } : { body, file }
}

async function parseRequest(request: IncomingMessage): Promise<{ body: Record<string, unknown>, file?: Buffer }> {
  const raw = await readBody(request)
  const contentType = request.headers['content-type'] ?? ''
  const parsed = contentType.startsWith('multipart/form-data')
    ? parseForm(raw, contentType)
    : { body: raw.length === 0 ? {} : JSON.parse(raw.toString('utf8')) as Record<string, unknown> }
  const markup = parsed.body['reply_markup']
  if (typeof markup === 'string') parsed.body['reply_markup'] = JSON.parse(markup) as unknown

  return parsed
}

function reply(response: ServerResponse, payload: object): void {
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result: payload }))
}

export class OfflineBotApi {
  public readonly calls: RecordedCall[] = []
  private readonly files = new Map<string, Buffer>()
  private readonly pending: Record<string, unknown>[] = []
  private nextUpdateId = 1
  private nextMessageId = 1000
  private server: Server | undefined

  public constructor(private readonly token: string) {}

  public get url(): string {
    const address = this.server?.address()
    if (typeof address !== 'object' || address === null) throw new Error('Offline Bot API is not listening')

    return `http://127.0.0.1:${String(address.port)}`
  }

  public addFile(fileId: string, bytes: Buffer): void {
    this.files.set(fileId, bytes)
  }

  public async close(): Promise<void> {
    const server = this.server
    if (server === undefined) return
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => { resolve() }))
  }

  public pushUpdate(update: Record<string, unknown>): number {
    const updateId = this.nextUpdateId++
    this.pending.push({ ...update, update_id: updateId })

    return updateId
  }

  public async start(): Promise<void> {
    this.server = createServer((request, response) => {
      this.route(request, response).catch((error: unknown) => {
        response.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ description: String(error), ok: false }))
      })
    })
    const server = this.server
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  }

  public async waitForCall(predicate: (call: RecordedCall) => boolean, { after, timeoutMs }: { after: number, timeoutMs: number }): Promise<RecordedCall> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const found = this.calls.slice(after).find(predicate)
      if (found !== undefined) return found
      await setTimeout(100)
    }

    throw new Error(`Offline Bot API: expected call did not arrive within ${String(timeoutMs)} ms`)
  }

  private async route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = request.url ?? ''
    const file = filePattern.exec(path)
    if (file !== null) { this.serveFile({ fileId: file[2] ?? '', token: file[1] ?? '' }, response)

 return }

    const [, token = '', method = ''] = methodPattern.exec(path) ?? []
    if (token !== this.token) {
      response.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ description: 'Unauthorized', ok: false }))

      return
    }

    await this.handle({ method, token }, { request, response })
  }

  private serveFile({ fileId, token }: { fileId: string, token: string }, response: ServerResponse): void {
    const bytes = this.files.get(fileId)
    if (token !== this.token || bytes === undefined) {
      response.writeHead(404).end()

      return
    }

    response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(bytes)
  }

  private async handle(route: Route, { request, response }: { request: IncomingMessage, response: ServerResponse }): Promise<void> {
    const parsed = await parseRequest(request)
    if (route.method === 'getUpdates') { reply(response, await this.updates(parsed.body))

 return }

    if (route.method === 'getFile') { reply(response, this.fileInfo(String(parsed.body['file_id'])))

 return }

    this.calls.push({ ...parsed, method: route.method })
    reply(response, { chat: { id: Number(parsed.body['chat_id'] ?? 0), type: 'private' }, date: Math.floor(Date.now() / 1000), message_id: this.nextMessageId++ })
  }

  private fileInfo(fileId: string): object {
    return { file_id: fileId, file_path: `files/${fileId}`, file_size: this.files.get(fileId)?.byteLength ?? 0, file_unique_id: fileId }
  }

  private async updates(body: Record<string, unknown>): Promise<object[]> {
    const offset = typeof body['offset'] === 'number' ? body['offset'] : 0
    this.pending.splice(0, this.pending.findIndex((update) => Number(update['update_id']) >= offset) >>> 0)
    const deadline = Date.now() + Math.min(Number(body['timeout'] ?? 0), 1) * 1000
    while (this.pending.length === 0 && Date.now() < deadline) await setTimeout(50)

    return [...this.pending]
  }
}
