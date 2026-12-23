import { Readable } from 'node:stream'

import { describe, expect, it } from 'vitest'

import { readBody, uploadType } from '../web-body'

function source(chunks: Buffer[], length?: number): Readable & { headers: Record<string, string> } {
  return Object.assign(Readable.from(chunks), { headers: length === undefined ? {} : { 'content-length': String(length) } })
}

describe('upload limits', () => {
  it('refuses a body whose declared size is over the limit without reading it', async () => {
    const body = source([Buffer.alloc(10)], 2000)

    expect((await readBody(body, 1000)).unwrapErr()).toBe('too_large')
    expect(body.readableEnded).toBe(false)
  })

  it('refuses a streamed body that grows over the limit', async () => {
    expect((await readBody(source([Buffer.alloc(600), Buffer.alloc(600)]), 1000)).unwrapErr()).toBe('too_large')
  })

  it('accepts a body at the limit and refuses an empty one', async () => {
    expect((await readBody(source([Buffer.alloc(400), Buffer.alloc(600)], 1000), 1000)).unwrap().byteLength).toBe(1000)
    expect((await readBody(source([]), 1000)).unwrapErr()).toBe('empty')
  })

  it('accepts only JPEG and PNG uploads', () => {
    expect(uploadType({ 'content-type': 'image/png' })).toBe('image/png')
    expect(uploadType({ 'content-type': 'image/jpeg; charset=binary' })).toBe('image/jpeg')
    expect(uploadType({ 'content-type': 'image/webp' })).toBeNull()
    expect(uploadType({ 'content-type': 'text/html' })).toBeNull()
    expect(uploadType({})).toBeNull()
  })
})
