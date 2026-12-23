import { afterEach, describe, expect, it, vi } from 'vitest'

import type { EditingMetricsPort } from '@/modules/editing/application/ports/editing-metrics.port'

import { MlRejectedError } from '@/modules/editing/application/errors/ml-rejected.error'
import { MlUnavailableError } from '@/modules/editing/application/errors/ml-unavailable.error'
import { MlEnv } from '@/modules/editing/infrastructure/configs/envs/editing.env'
import { MlConfig } from '@/modules/editing/infrastructure/configs/ml.config'

import { HttpMlEditAdapter } from '../http-ml-edit.adapter'

const config = new MlConfig(Object.assign(new MlEnv(), { ML_BASE_URL: 'http://ml.test', ML_TIMEOUT_MS: 1000 }))
const metrics = { startMlTimer: () => () => undefined } as unknown as EditingMetricsPort
const request = { dx: null, dy: null, image: Buffer.from('img'), mask: null, operation: 'segment' } as const

function respond(body: ReadableStream<Uint8Array> | string): void {
  vi.stubGlobal('fetch', async () => Promise.resolve(new Response(body, { status: 200 })))
}

describe('HttpMlEditAdapter', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('treats a body that breaks off mid-transfer as transient', async () => {
    respond(new ReadableStream({ start: (controller) => { controller.error(new Error('body timeout')) } }))

    expect((await new HttpMlEditAdapter(config, metrics).edit(request)).unwrapErr()).toBeInstanceOf(MlUnavailableError)
  })

  it('treats malformed JSON as a permanent rejection', async () => {
    respond('{"image_base64": ')

    expect((await new HttpMlEditAdapter(config, metrics).edit(request)).unwrapErr()).toBeInstanceOf(MlRejectedError)
  })
})
