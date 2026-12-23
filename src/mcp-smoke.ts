import { parseArgs } from 'node:util'

import { DEFAULT_SCRIPT, parseScriptedTurn } from '@/modules/editing/user-interface/agent/dialogue-script'
import { runMcpSmoke } from '@/modules/editing/user-interface/mcp/mcp-smoke-runner'
import { serializeLogError } from '@/platform/logging/serialize-log-error'


function environment(): Record<string, string> {
  return Object.fromEntries(Object.entries(process.env).flatMap(([key, value]) => value === undefined ? [] : [[key, value]]))
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      'image': { default: 'photos/cat.jpeg', type: 'string' },
      'out': { default: `artifacts/agent-mcp-smoke/${new Date().toISOString().replaceAll(/[:.]/g, '-')}`, type: 'string' },
      'say': { multiple: true, type: 'string' },
      'server': { default: 'node dist/src/mcp.js', type: 'string' },
      'timeout-ms': { default: '2400000', type: 'string' },
    },
  })
  const [command = 'node', ...args] = values.server.split(' ')
  const report = await runMcpSmoke({
    env: environment(), image: values.image, out: values.out, requestTimeoutMs: Number(values['timeout-ms']), script: values.say?.map(parseScriptedTurn) ?? DEFAULT_SCRIPT, server: { args, command },
  })
  const passed = Object.values(report.checks).every(Boolean)
  const turns = report.turns.map(({ kind, say, text }) => ({ kind, say, text }))
  process.stdout.write(`${JSON.stringify({ checks: report.checks, out: values.out, passed, problems: report.problems, turns }, null, 2)}\n`)

  return passed ? 0 : 1
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    process.stderr.write(`${JSON.stringify({ err: serializeLogError(error), msg: 'MCP smoke failed' })}\n`)
    process.exit(1)
  },
)
