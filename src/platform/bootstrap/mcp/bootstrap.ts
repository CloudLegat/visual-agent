import type { INestApplicationContext } from '@nestjs/common'

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { NestApplicationContextOptions } from '@nestjs/common/interfaces/nest-application-context-options.interface'
import { NestFactory } from '@nestjs/core'
import { CommandBus, QueryBus } from '@nestjs/cqrs'
import { Logger } from 'nestjs-pino'

import { AgentDialogue } from '@/modules/editing/user-interface/agent/agent-dialogue'
import { McpEnv } from '@/modules/editing/user-interface/mcp/envs/mcp.env'
import { registerAgentTools } from '@/modules/editing/user-interface/mcp/mcp-tools'

import { ProcessModule } from '../process-module'

interface McpProcess {
  app: INestApplicationContext
  server: McpServer
}

export const start = async (envs: NodeJS.ProcessEnv): Promise<McpProcess> => {
  const env = McpEnv.schema.parse(envs)
  const app = await NestFactory.createApplicationContext(
    ProcessModule.forRootAsync({ envs: { ...envs, LOG_STDERR: 'true' }, mode: 'mcp' }), Object.assign(new NestApplicationContextOptions(), { bufferLogs: true }),
  )
  app.useLogger(app.get(Logger))
  const dialogue = new AgentDialogue({ commandBus: app.get(CommandBus), queryBus: app.get(QueryBus) }, { ownerId: env.MCP_OWNER_ID, timeoutMs: env.MCP_TURN_TIMEOUT_MS })
  const server = new McpServer({ name: 'visual-agent', version: '0.2.0' })
  registerAgentTools(server, { dialogue, imageRoot: env.MCP_IMAGE_ROOT })
  await server.connect(new StdioServerTransport())

  return { app, server }
}
