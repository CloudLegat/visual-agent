import { NestApplicationContextOptions } from '@nestjs/common/interfaces/nest-application-context-options.interface'
import { BootstrapConsole } from 'nestjs-console'
import { Logger } from 'nestjs-pino'

import { CliModule } from './cli.module'

export const start = async (envs: NodeJS.ProcessEnv): Promise<void> => {
  const bootstrap = new BootstrapConsole({
    contextOptions: Object.assign(new NestApplicationContextOptions(), { bufferLogs: true }),
    module: CliModule.forRootAsync({ envs }),
    useDecorators: true,
  })
  const app = await bootstrap.init()
  const logger = app.get(Logger)
  app.useLogger(logger)

  try {
    await app.init()
    await bootstrap.boot()
  } catch (error) {
    logger.error(error)
    process.exitCode = 1
  } finally {
    await app.close()
  }
}
