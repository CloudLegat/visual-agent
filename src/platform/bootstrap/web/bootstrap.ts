import type { INestApplicationContext } from '@nestjs/common'
import type { Server } from 'node:http'

import { NestApplicationContextOptions } from '@nestjs/common/interfaces/nest-application-context-options.interface'
import { NestFactory } from '@nestjs/core'
import { CommandBus, QueryBus } from '@nestjs/cqrs'
import { Logger } from 'nestjs-pino'

import { WebEnv } from '@/modules/editing/user-interface/web/envs/web.env'
import { AttemptLimiter, WebAccess } from '@/modules/editing/user-interface/web/web-access'
import { WebApi } from '@/modules/editing/user-interface/web/web-api'
import { WebServer } from '@/modules/editing/user-interface/web/web-server'

import { ProcessModule } from '../process-module'

interface WebProcess {
  app: INestApplicationContext
  server: Server
}

export const start = async (envs: NodeJS.ProcessEnv): Promise<WebProcess> => {
  const env = WebEnv.schema.parse(envs)
  const app = await NestFactory.createApplicationContext(ProcessModule.forRootAsync({ envs, mode: 'web' }), Object.assign(new NestApplicationContextOptions(), { bufferLogs: true }))
  const logger = app.get(Logger)
  app.useLogger(logger)
  const api = new WebApi({ commandBus: app.get(CommandBus), queryBus: app.get(QueryBus) })
  const settings = { basePath: env.WEB_BASE_PATH, maxUploadBytes: env.WEB_MAX_UPLOAD_BYTES, staticDir: env.WEB_STATIC_DIR }
  const web = new WebServer({ access: new WebAccess(env.WEB_ACCESS_CODES), api, limiter: new AttemptLimiter({ max: 10, windowMs: 15 * 60_000 }), logger, settings })
  const server = await web.listen({ host: env.WEB_HOST, port: env.WEB_PORT })
  logger.log(`web listening on ${env.WEB_HOST}:${String(env.WEB_PORT)}${env.WEB_BASE_PATH}/`)

  return { app, server }
}
