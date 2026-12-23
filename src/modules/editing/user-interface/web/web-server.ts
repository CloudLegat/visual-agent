import type { LoggerService } from '@nestjs/common'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'

import { readFile, realpath } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'

import type { AttemptLimiter, WebAccess, WebGrant } from './web-access'
import type { ApiResponse, WebApi } from './web-api'

import { accessCookie } from './web-access'
import { declaredTooLarge, readBody, uploadType } from './web-body'

export interface WebSettings {
  basePath: string
  maxUploadBytes: number
  staticDir: string | undefined
}

interface RouteContext {
  grant: WebGrant
  params: string[]
  request: IncomingMessage
  url: URL
}

interface Route {
  handle: (context: RouteContext) => Promise<ApiResponse>
  method: string
  pattern: RegExp
}

const MAX_JSON_BYTES = 16 * 1024
const UUID = '([\\da-f]{8}-[\\da-f]{4}-[\\da-f]{4}-[\\da-f]{4}-[\\da-f]{12})'
const CONTENT_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
}
const PAGE_POLICY = "default-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
const BASE_HEADERS = { 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' }

const json = (status: number, body: object): ApiResponse => ({ json: body, status })
const empty = (status: number): ApiResponse => ({ status })

function codeFrom(body: Buffer): string | null {
  try {
    const code = (JSON.parse(body.toString('utf8')) as { code?: unknown } | null)?.code

    return typeof code === 'string' && code.length <= 200 ? code.trim() : null
  } catch {
    return null
  }
}

function relativePath(pathname: string, basePath: string): string | null {
  try {
    return decodeURIComponent(pathname.slice(basePath.length + 1)) || 'index.html'
  } catch {
    return null
  }
}

function clientOf(request: IncomingMessage): string {
  const forwarded = request.headers['x-real-ip']

  return typeof forwarded === 'string' && forwarded !== '' ? forwarded : request.socket.remoteAddress ?? 'unknown'
}

function isSecure(request: IncomingMessage): boolean {
  return request.headers['x-forwarded-proto'] === 'https'
}

function sendApi(response: ServerResponse, result: ApiResponse): void {
  if (result.file === undefined) {
    response.writeHead(result.status, { ...BASE_HEADERS, 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' })
    response.end(result.json === undefined ? undefined : JSON.stringify(result.json))

    return
  }

  const disposition = result.file.download === null ? 'inline' : `attachment; filename="${result.file.download}"`
  response.writeHead(result.status, { ...BASE_HEADERS, 'Cache-Control': 'private, max-age=31536000, immutable', 'Content-Disposition': disposition, 'Content-Type': result.file.mime })
  response.end(result.file.bytes)
}

export class WebServer {
  private readonly routes: Route[]

  public constructor(private readonly deps: { access: WebAccess, api: Pick<WebApi, 'image' | 'job' | 'message' | 'project' | 'restore' | 'upload'>, limiter: AttemptLimiter, logger: LoggerService, settings: WebSettings }) {
    const { api } = deps
    this.routes = [
      { handle: async () => Promise.resolve(empty(204)), method: 'GET', pattern: /^access$/ },
      { handle: async ({ grant, request }) => this.upload({ grant, request }), method: 'POST', pattern: /^uploads$/ },
      { handle: async ({ grant, params, request }) => api.message({ body: await this.jsonBody(request), grant, sessionId: params[0] ?? '' }), method: 'POST', pattern: new RegExp(`^projects/${UUID}/messages$`) },
      { handle: async ({ grant, params }) => api.project({ grant, sessionId: params[0] ?? '' }), method: 'GET', pattern: new RegExp(`^projects/${UUID}$`) },
      { handle: async ({ grant, params, request }) => api.restore({ body: await this.jsonBody(request), grant, sessionId: params[0] ?? '' }), method: 'POST', pattern: new RegExp(`^projects/${UUID}/restore$`) },
      { handle: async (context) => this.image(context), method: 'GET', pattern: new RegExp(`^projects/${UUID}/versions/(\\d{1,6})/image$`) },
      { handle: async ({ grant, params }) => api.job({ grant, jobId: params[0] ?? '' }), method: 'GET', pattern: new RegExp(`^jobs/${UUID}$`) },
    ]
  }

  public async listen({ host, port }: { host: string, port: number }): Promise<Server> {
    const server = createServer((request, response) => {
      void this.handle(request, response)
    })
    await new Promise<void>((resolve) => server.listen(port, host, resolve))

    return server
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const started = Date.now()
    const url = new URL(request.url ?? '/', 'http://localhost')
    try {
      await this.dispatch({ request, response, url })
    } catch (error) {
      this.deps.logger.error({ err: error, msg: 'Web request failed', path: url.pathname })
      if (!response.headersSent) sendApi(response, json(500, { error: 'unavailable' }))
    }

    this.deps.logger.log({ method: request.method, ms: Date.now() - started, msg: 'Web request', path: url.pathname, status: response.statusCode })
  }

  private async dispatch({ request, response, url }: { request: IncomingMessage, response: ServerResponse, url: URL }): Promise<void> {
    const { basePath } = this.deps.settings
    if (url.pathname === basePath) {
      response.writeHead(308, { ...BASE_HEADERS, Location: `${basePath}/` }).end()

      return
    }

    const apiPrefix = `${basePath}/api/`
    if (url.pathname.startsWith(apiPrefix)) {
      sendApi(response, await this.api({ request, response, route: url.pathname.slice(apiPrefix.length), url }))

      return
    }

    await this.serveStatic({ response, url })
  }

  private async api({ request, response, route, url }: { request: IncomingMessage, response: ServerResponse, route: string, url: URL }): Promise<ApiResponse> {
    if (route === 'health') return json(200, { max_upload_bytes: this.deps.settings.maxUploadBytes, ok: true })
    if (route === 'access' && request.method !== 'GET') return this.access({ request, response })
    const grant = this.deps.access.fromCookie(request.headers.cookie)

    return grant === null ? json(401, { error: 'access_required' }) : this.route({ grant, request, route, url })
  }

  private async route({ grant, request, route, url }: { grant: WebGrant, request: IncomingMessage, route: string, url: URL }): Promise<ApiResponse> {
    const found = this.routes.map((candidate) => ({ candidate, match: candidate.method === request.method ? candidate.pattern.exec(route) : null }))
      .find(({ match }) => match !== null)

    return found?.match == null ? json(404, { error: 'not_found' }) : found.candidate.handle({ grant, params: found.match.slice(1), request, url })
  }

  private async access({ request, response }: { request: IncomingMessage, response: ServerResponse }): Promise<ApiResponse> {
    const cookie = { path: this.deps.settings.basePath, secure: isSecure(request) }
    if (request.method === 'DELETE') {
      response.setHeader('Set-Cookie', accessCookie({ ...cookie, grant: null }))

      return empty(204)
    }

    const code = codeFrom(await this.jsonBody(request))
    const result = this.login({ client: clientOf(request), code })
    if (result.retryAfter > 0) response.setHeader('Retry-After', result.retryAfter)
    if (result.grant !== null) response.setHeader('Set-Cookie', accessCookie({ ...cookie, grant: result.grant }))

    return result.response
  }

  private login({ client, code }: { client: string, code: string | null }): { grant: WebGrant | null, response: ApiResponse, retryAfter: number } {
    const { access, limiter } = this.deps
    const now = Date.now()
    const retryAfter = Math.ceil(limiter.retryAfterMs({ client, now }) / 1000)
    if (retryAfter > 0) return { grant: null, response: json(429, { error: 'too_many_attempts', retry_after_s: retryAfter }), retryAfter }

    const grant = code === null ? null : access.check(code)
    if (grant === null) {
      limiter.fail({ client, now })

      return { grant: null, response: json(401, { error: 'invalid_code' }), retryAfter }
    }

    limiter.reset(client)

    return { grant, response: empty(204), retryAfter }
  }

  private async upload({ grant, request }: { grant: WebGrant, request: IncomingMessage }): Promise<ApiResponse> {
    const { maxUploadBytes } = this.deps.settings
    const tooLarge = json(413, { error: 'too_large', limit_bytes: maxUploadBytes })
    if (uploadType(request.headers) === null) return json(415, { error: 'unsupported' })
    if (declaredTooLarge(request, maxUploadBytes)) return tooLarge
    const body = await readBody(request, maxUploadBytes)

    if (body.isOk()) return this.deps.api.upload({ bytes: body.unwrap(), grant })

    return body.unwrapErr() === 'too_large' ? tooLarge : json(400, { error: 'empty' })
  }

  private async image({ grant, params, url }: RouteContext): Promise<ApiResponse> {
    return this.deps.api.image({ download: url.searchParams.get('download') === '1', grant, sessionId: params[0] ?? '', version: Number(params[1]) })
  }

  private async jsonBody(request: IncomingMessage): Promise<Buffer> {
    const body = await readBody(request, MAX_JSON_BYTES)

    return body.unwrapOr(Buffer.alloc(0))
  }

  private async serveStatic({ response, url }: { response: ServerResponse, url: URL }): Promise<void> {
    const file = await this.staticFile(url.pathname)
    if (file === null) {
      response.writeHead(404, { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found')

      return
    }

    const type = CONTENT_TYPES[path.extname(file.path)] ?? 'application/octet-stream'
    const cache = file.path.endsWith('.html') ? 'no-cache' : 'public, max-age=300'
    response.writeHead(200, { ...BASE_HEADERS, 'Cache-Control': cache, 'Content-Security-Policy': PAGE_POLICY, 'Content-Type': type, 'X-Frame-Options': 'DENY' })
    response.end(file.bytes)
  }

  private async staticFile(pathname: string): Promise<{ bytes: Buffer, path: string } | null> {
    const { basePath, staticDir } = this.deps.settings
    if (staticDir === undefined || !pathname.startsWith(`${basePath}/`)) return null
    const relative = relativePath(pathname, basePath)
    if (relative === null) return null
    const root = await realpath(staticDir)
    const target = await realpath(path.resolve(root, relative)).catch(() => null)
    if (target === null || !target.startsWith(`${root}${path.sep}`)) return null
    const bytes = await readFile(target).catch(() => null)

    return bytes === null ? null : { bytes, path: target }
  }
}
