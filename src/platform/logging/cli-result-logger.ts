import type { PinoLogger } from 'nestjs-pino'
import type { Logger } from 'pino'

export function createCliResultLogger(logger: PinoLogger, context: string): Logger {
  return logger.logger.child({ context }, { level: 'info' })
}
