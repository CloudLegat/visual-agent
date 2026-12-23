import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

const ACCESS_COOKIE = 'va_access'

const COOKIE_MAX_AGE_S = 14 * 24 * 60 * 60
const MAX_TRACKED_CLIENTS = 5000

export interface WebGrant {
  ownerId: string
  token: string
}

interface Entry {
  code: string
  grant: WebGrant
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

function sameSecret(expected: string, given: string): boolean {
  return timingSafeEqual(digest(expected), digest(given))
}

function grantFor(code: string): WebGrant {
  return {
    ownerId: `local:web-${createHash('sha256').update(`visual-agent-web-owner:${code}`).digest('hex').slice(0, 16)}`,
    token: createHmac('sha256', code).update('visual-agent-web-access:v1').digest('base64url'),
  }
}

function readCookie(header: string | undefined, name: string): string | null {
  const pair = (header ?? '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))

  return pair === undefined ? null : pair.slice(name.length + 1)
}

export function accessCookie({ grant, path, secure }: { grant: WebGrant | null, path: string, secure: boolean }): string {
  const value = grant === null ? `${ACCESS_COOKIE}=; Max-Age=0` : `${ACCESS_COOKIE}=${grant.token}; Max-Age=${String(COOKIE_MAX_AGE_S)}`

  return `${value}; Path=${path}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`
}

export class WebAccess {
  private readonly entries: Entry[]

  public constructor(codes: readonly string[]) {
    this.entries = codes.map((code) => ({ code, grant: grantFor(code) }))
  }

  public check(code: string): WebGrant | null {
    return this.entries.reduce<WebGrant | null>((found, entry) => sameSecret(entry.code, code) ? entry.grant : found, null)
  }

  public fromCookie(header: string | undefined): WebGrant | null {
    const token = readCookie(header, ACCESS_COOKIE)
    if (token === null || token === '') return null

    return this.entries.reduce<WebGrant | null>((found, { grant }) => sameSecret(grant.token, token) ? grant : found, null)
  }
}

export class AttemptLimiter {
  private readonly failures = new Map<string, number[]>()

  public constructor(private readonly limits: { max: number, windowMs: number }) {}

  public retryAfterMs({ client, now }: { client: string, now: number }): number {
    if (this.failures.size >= MAX_TRACKED_CLIENTS && !this.failures.has(client)) return this.capacityRetryAfterMs(now)

    const recent = this.recent({ client, now })
    const [oldest] = recent

    return recent.length < this.limits.max || oldest === undefined ? 0 : oldest + this.limits.windowMs - now
  }

  public fail({ client, now }: { client: string, now: number }): void {
    if (this.failures.size >= MAX_TRACKED_CLIENTS && !this.failures.has(client)) return
    this.failures.set(client, [...this.recent({ client, now }), now])
  }

  public reset(client: string): void {
    this.failures.delete(client)
  }

  private capacityRetryAfterMs(now: number): number {
    let nextExpiry = now + this.limits.windowMs
    for (const [client, failures] of this.failures) {
      const expires = (failures.at(-1) ?? 0) + this.limits.windowMs
      if (expires <= now) {
        this.failures.delete(client)

        return 0
      }

      nextExpiry = Math.min(nextExpiry, expires)
    }

    return nextExpiry - now
  }

  private recent({ client, now }: { client: string, now: number }): number[] {
    return (this.failures.get(client) ?? []).filter((at) => at > now - this.limits.windowMs)
  }
}
