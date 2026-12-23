import 'reflect-metadata'

import { start } from '@/platform/bootstrap/web/bootstrap'
import { serializeLogError } from '@/platform/logging/serialize-log-error'

start(process.env).then(
  ({ app, server }) => {
    const stop = (): void => {
      server.close()
      void app.close().then(() => process.exit(0))
    }

    process.once('SIGTERM', stop)
    process.once('SIGINT', stop)
  },
  (error: unknown) => {
    process.stderr.write(`${JSON.stringify({ err: serializeLogError(error), msg: 'Web server failed to start' })}\n`)
    process.exit(1)
  },
)
