import { AsyncLocalStorage } from 'node:async_hooks'

import { z } from 'zod'

export const stages = new AsyncLocalStorage<object[]>()

export function recordCall(path: string, body: unknown): void {
  const result = z.object({ diagnostics: z.array(z.record(z.string(), z.unknown())) }).safeParse(body)
  stages.getStore()?.push({ events: result.data?.diagnostics ?? [], path })
}
