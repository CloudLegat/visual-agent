import 'reflect-metadata'

import { start } from '@/platform/bootstrap/mcp/bootstrap'
import { serializeLogError } from '@/platform/logging/serialize-log-error'

start(process.env).then(
  ({ app, server }) => {
    process.stdin.once('end', () => {
      void Promise.allSettled([server.close(), app.close()]).then(() => process.exit(0))
    })
  },
  (error: unknown) => {
    process.stderr.write(`${JSON.stringify({ err: serializeLogError(error), msg: 'MCP server failed to start' })}\n`)
    process.exit(1)
  },
)
