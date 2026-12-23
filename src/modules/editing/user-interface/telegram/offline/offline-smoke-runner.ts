import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'

import { z } from 'zod'

import type { ScriptedTurn } from '@/modules/editing/user-interface/agent/dialogue-script'

import { start as startTelegram } from '@/platform/bootstrap/telegram/bootstrap'

import { OfflineBotApi } from './offline-bot-api'
import { newSmokeRun, sha256, type SmokeResult, type SmokeStep, SmokeStepError, TelegramSmoke } from './telegram-smoke'

const OFFLINE_TOKEN = '000000:offline-smoke-token'
const SHUTDOWN_TIMEOUT_MS = 15_000
const GPU_PROVIDER = 'CUDAExecutionProvider'

const mlHealthSchema = z.object({
  ok: z.boolean(),
  preload_error: z.string().nullable().optional(),
  providers: z.record(z.string(), z.array(z.string())),
})

type GpuRequirement = { mlBaseUrl: string, kind: 'require' } | { kind: 'skip-test-only' }

export type SmokeScenario = { kind: 'buttons' } | { kind: 'dialogue', script: readonly ScriptedTurn[] }

export interface OfflineSmokeOptions {
  envs: NodeJS.ProcessEnv
  gpu: GpuRequirement
  imagePath: string
  onStep?: (step: SmokeStep) => void
  out: string
  scenario?: SmokeScenario
  stepTimeoutMs: number
}

export interface OfflineSmokeReport extends SmokeResult {
  gpu: { after: unknown, before: unknown }
}

async function gpuSnapshot(gpu: GpuRequirement): Promise<unknown> {
  if (gpu.kind === 'skip-test-only') return { skipped: 'test-only ML double' }
  const response = await fetch(`${gpu.mlBaseUrl}/health`, { signal: AbortSignal.timeout(10_000) })
  const health = mlHealthSchema.parse(await response.json())
  const models = Object.entries(health.providers)
  const offGpu = models.filter(([, providers]) => providers[0] !== GPU_PROVIDER).map(([model]) => model)
  if (!health.ok || health.preload_error != null || models.length < 2 || offGpu.length > 0) {
    throw new Error(`ML is not running every model on ${GPU_PROVIDER}: ${JSON.stringify(health)}`)
  }

  return health
}

async function writeStep(out: string, { index, step: { call, ms, name } }: { index: number, step: SmokeStep }): Promise<object> {
  const file = `${String(index + 1).padStart(2, '0')}-${name}.png`
  if (call.file !== undefined) await writeFile(path.join(out, file), call.file)

  return { body: call.body, file: call.file === undefined ? null : file, method: call.method, ms, name, sha256: sha256(call.file) }
}

async function writeTranscript(out: string, report: { failure?: string, gpu?: object, steps: SmokeStep[] } & Partial<Omit<SmokeResult, 'steps'>>): Promise<void> {
  await mkdir(out, { recursive: true })
  const steps: object[] = []
  for (const [index, step] of report.steps.entries()) steps.push(await writeStep(out, { index, step }))
  await writeFile(path.join(out, 'transcript.json'), JSON.stringify({ ...report, steps }, null, 2))
}

async function writeFailure(out: string, { before, error }: { before: unknown, error: unknown }): Promise<void> {
  const partial = error instanceof SmokeStepError ? error.partial : []
  await writeTranscript(out, { failure: error instanceof Error ? error.message : String(error), gpu: { before }, steps: partial })
}

async function bounded(close: () => Promise<void>): Promise<void> {
  const timeout = new AbortController()
  await Promise.race([close().catch(() => undefined), setTimeout(SHUTDOWN_TIMEOUT_MS, undefined, { signal: timeout.signal }).catch(() => undefined)])
  timeout.abort()
}

async function runScenario(options: OfflineSmokeOptions, api: OfflineBotApi): Promise<SmokeResult> {
  const image = await readFile(options.imagePath)
  const app = await startTelegram({
    ...options.envs, TELEGRAM_API_BASE_URL: api.url, TELEGRAM_BOT_TOKEN: OFFLINE_TOKEN, TELEGRAM_NOTIFY_ROUTE: 'telegram-smoke', TELEGRAM_POLL_TIMEOUT_SEC: '1',
  })
  try {
    const smoke = new TelegramSmoke(api, { run: newSmokeRun(), stepTimeoutMs: options.stepTimeoutMs, ...(options.onStep === undefined ? {} : { onStep: options.onStep }) })

    const scenario = options.scenario ?? { kind: 'buttons' }

    return await (scenario.kind === 'dialogue' ? smoke.dialogue(image, scenario.script) : smoke.run(image))
  } finally {
    await bounded(async () => app.close())
  }
}

export async function runOfflineSmoke(options: OfflineSmokeOptions): Promise<OfflineSmokeReport> {
  const before = await gpuSnapshot(options.gpu)
  const api = new OfflineBotApi(OFFLINE_TOKEN)
  await api.start()
  try {
    const result = await runScenario(options, api)
    const gpu = { after: await gpuSnapshot(options.gpu), before }
    await writeTranscript(options.out, { ...result, gpu })

    return { ...result, gpu }
  } catch (error) {
    await writeFailure(options.out, { before, error })
    throw error
  } finally {
    await bounded(async () => api.close())
  }
}
