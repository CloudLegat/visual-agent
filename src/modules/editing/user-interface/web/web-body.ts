import type { IncomingHttpHeaders } from 'node:http'

import { Err, Ok, type Result } from 'oxide.ts'

export interface BodySource extends AsyncIterable<Buffer | string> {
  headers: IncomingHttpHeaders
}

export type BodyError = 'empty' | 'too_large'

const UPLOAD_TYPES = new Set(['image/jpeg', 'image/png'])

export function declaredTooLarge({ headers }: BodySource, limit: number): boolean {
  const declared = Number(headers['content-length'] ?? 0)

  return Number.isFinite(declared) && declared > limit
}

async function collect(source: BodySource, limit: number): Promise<{ chunks: Buffer[], size: number }> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of source) {
    size += chunk.length
    if (size <= limit) chunks.push(Buffer.from(chunk))
  }

  return { chunks, size }
}

export async function readBody(source: BodySource, limit: number): Promise<Result<Buffer, BodyError>> {
  if (declaredTooLarge(source, limit)) return Err('too_large')
  const { chunks, size } = await collect(source, limit)
  if (size > limit) return Err('too_large')

  return size === 0 ? Err('empty') : Ok(Buffer.concat(chunks))
}

export function uploadType(headers: IncomingHttpHeaders): string | null {
  const type = (headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? ''

  return UPLOAD_TYPES.has(type) ? type : null
}
