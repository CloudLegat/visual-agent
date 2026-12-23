import { describe, expect, it } from 'vitest'

import { accessCookie, AttemptLimiter, WebAccess } from '../web-access'

const access = new WebAccess(['first-code-123', 'second-code-456'])

describe('WebAccess', () => {
  it('accepts only a configured code and gives each code its own owner', () => {
    const first = access.check('first-code-123')
    const second = access.check('second-code-456')

    expect(first?.ownerId).toMatch(/^local:web-[\da-f]{16}$/)
    expect(second?.ownerId).not.toEqual(first?.ownerId)
    expect(access.check('first-code-12')).toBeNull()
    expect(access.check('')).toBeNull()
    expect(access.check('FIRST-CODE-123')).toBeNull()
  })

  it('recognises its own cookie and rejects a forged or empty one', () => {
    const grant = access.check('first-code-123')
    if (grant === null) throw new Error('code rejected')
    const header = accessCookie({ grant, path: '/visual-agent', secure: true }).split(';')[0]

    expect(access.fromCookie(`theme=dark; ${header ?? ''}`)).toEqual(grant)
    expect(access.fromCookie('va_access=forged')).toBeNull()
    expect(access.fromCookie('va_access=')).toBeNull()
    expect(access.fromCookie(undefined)).toBeNull()
    expect(new WebAccess(['another-code-789']).fromCookie(header)).toBeNull()
  })

  it('never puts the code itself into the cookie', () => {
    const grant = access.check('first-code-123')
    if (grant === null) throw new Error('code rejected')

    expect(accessCookie({ grant, path: '/visual-agent', secure: false })).not.toContain('first-code-123')
    expect(accessCookie({ grant, path: '/visual-agent', secure: true })).toContain('HttpOnly; SameSite=Strict; Secure')
  })
})

describe('AttemptLimiter', () => {
  it('blocks a client after too many wrong codes until the window passes', () => {
    const limiter = new AttemptLimiter({ max: 3, windowMs: 1000 })
    for (const now of [0, 10, 20]) limiter.fail({ client: 'a', now })

    expect(limiter.retryAfterMs({ client: 'a', now: 30 })).toBe(970)
    expect(limiter.retryAfterMs({ client: 'b', now: 30 })).toBe(0)
    expect(limiter.retryAfterMs({ client: 'a', now: 1001 })).toBe(0)
    limiter.reset('a')
    expect(limiter.retryAfterMs({ client: 'a', now: 40 })).toBe(0)
  })
})
