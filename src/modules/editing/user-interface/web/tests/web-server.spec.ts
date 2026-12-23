import type { AddressInfo } from 'node:net'

import { expect, it, vi } from 'vitest'

import { AttemptLimiter, WebAccess } from '../web-access'
import { WebServer } from '../web-server'

it('limits concurrent wrong codes to ten per proxy client', async () => {
  const web = new WebServer({
    access: new WebAccess(['fixture-access-code']),
    api: { image: vi.fn(), job: vi.fn(), message: vi.fn(), project: vi.fn(), restore: vi.fn(), upload: vi.fn() },
    limiter: new AttemptLimiter({ max: 10, windowMs: 15 * 60_000 }),
    logger: console,
    settings: { basePath: '/visual-agent', maxUploadBytes: 1024, staticDir: undefined },
  })
  const server = await web.listen({ host: '127.0.0.1', port: 0 })
  const { port } = server.address() as AddressInfo
  const post = async (client: string): Promise<Response> => fetch(`http://127.0.0.1:${String(port)}/visual-agent/api/access`, {
    body: JSON.stringify({ code: 'wrong-code' }),
    headers: { 'X-Real-IP': client },
    method: 'POST',
  })

  try {
    const failures = await Promise.all(Array.from({ length: 11 }, () => post('192.0.2.1')))
    expect(failures.map(({ status }) => status).sort()).toEqual([...Array.from({ length: 10 }, () => 401), 429])

    const blocked = await post('192.0.2.1')
    expect(blocked.status).toBe(429)
    expect(Number(blocked.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect((await post('192.0.2.2')).status).toBe(401)
  } finally {
    await new Promise<void>((resolve) => server.close(() => { resolve() }))
  }
})
