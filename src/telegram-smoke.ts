import 'reflect-metadata'

import { parseArgs } from 'node:util'

import { DEFAULT_SCRIPT, parseScriptedTurn } from '@/modules/editing/user-interface/agent/dialogue-script'
import { runOfflineSmoke, type SmokeScenario } from '@/modules/editing/user-interface/telegram/offline/offline-smoke-runner'
import { serializeLogError } from '@/platform/logging/serialize-log-error'

const STEP_TIMEOUT_MS: Record<SmokeScenario['kind'], string> = { buttons: '120000', dialogue: '2400000' }

function write(line: object): void {
  process.stderr.write(`${JSON.stringify(line)}\n`)
}

function scenarioOf({ say, scenario }: { say?: string[] | undefined, scenario: string }): SmokeScenario {
  if (scenario === 'dialogue') return { kind: 'dialogue', script: say?.map(parseScriptedTurn) ?? DEFAULT_SCRIPT }
  if (scenario === 'buttons') return { kind: 'buttons' }
  throw new Error('--scenario must be buttons or dialogue')
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      'image': { type: 'string' },
      'out': { default: `artifacts/telegram-smoke/${new Date().toISOString().replaceAll(/[:.]/g, '-')}`, type: 'string' },
      'say': { multiple: true, type: 'string' },
      'scenario': { default: 'buttons', type: 'string' },
      'step-timeout-ms': { type: 'string' },
    },
  })
  if (values.image === undefined) throw new Error('--image <path> is required')
  const scenario = scenarioOf(values)
  const report = await runOfflineSmoke({
    envs: process.env,
    gpu: { kind: 'require', mlBaseUrl: process.env['ML_BASE_URL'] ?? 'http://host.docker.internal:8787' },
    imagePath: values.image,
    onStep: ({ ms, name }) => { write({ ms, msg: 'Smoke step passed', step: name }) },
    out: values.out,
    scenario,
    stepTimeoutMs: Number(values['step-timeout-ms'] ?? STEP_TIMEOUT_MS[scenario.kind]),
  })
  const passed = Object.values(report.checks).every(Boolean)
  process.stdout.write(`${JSON.stringify({ checks: report.checks, out: values.out, passed, problems: report.problems ?? [], run: report.run }, null, 2)}\n`)

  return passed ? 0 : 1
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    write({ err: serializeLogError(error), msg: 'Offline Telegram smoke failed; partial transcript written to --out' })
    process.exit(1)
  },
)
