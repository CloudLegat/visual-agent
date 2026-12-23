import { CommandBus, QueryBus } from '@nestjs/cqrs'
import { Command, Console } from 'nestjs-console'
import { PinoLogger } from 'nestjs-pino'
import { z } from 'zod'

import type { RecoveryOutcome } from '@/modules/editing/application/commands/handlers/recover-jobs-command.handler'
import type { HealthReport } from '@/modules/editing/application/ports/system-health.port'

import { RecoverJobsCommand } from '@/modules/editing/application/commands/recover-jobs.command'
import { CheckHealthQuery } from '@/modules/editing/application/queries/check-health.query'
import { createCliResultLogger } from '@/platform/logging/cli-result-logger'

import { AgentChat } from './agent-chat'
import { LocalDemo } from './local-demo'

const demoOptions = z.object({
  direction: z.enum(['down', 'left', 'right', 'up']).default('right'),
  image: z.string().min(1),
  out: z.string().min(1).default(`artifacts/demo/${new Date().toISOString().replaceAll(/[:.]/g, '-')}`),
  timeoutMs: z.coerce.number().int().min(1000).default(600_000),
})

const agentOptions = z.object({
  image: z.string().min(1).optional(),
  instruction: z.string().min(1).optional(),
  out: z.string().min(1).default(`artifacts/agent-cli/${new Date().toISOString().replaceAll(/[:.]/g, '-')}`),
  owner: z.string().regex(/^local:[\w.-]{1,48}$/).default('local:cli'),
  session: z.uuid().optional(),
  timeoutMs: z.coerce.number().int().min(1000).default(2_400_000),
}).refine(({ image, session }) => (image === undefined) !== (session === undefined), 'Pass either --image or --session')

@Console()
export class EditingCommand {
  private readonly logger: ReturnType<typeof createCliResultLogger>

  public constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
    logger: PinoLogger,
  ) {
    this.logger = createCliResultLogger(logger, EditingCommand.name)
  }

  @Command({
    command: 'demo',
    description: 'Upload an image, select the main object, remove it, undo, move it, undo; export evidence files',
    options: [
      { flags: '--image <path>', required: true },
      { flags: '--out <dir>', required: false },
      { flags: '--direction <left|right|up|down>', required: false },
      { flags: '--timeout-ms <ms>', required: false },
    ],
  })
  public async demo(raw: unknown): Promise<void> {
    const summary = await new LocalDemo({ commandBus: this.commandBus, queryBus: this.queryBus }, demoOptions.parse(raw)).run()
    this.logger.info(summary, 'Demo finished')
    if (!summary.passed) throw new Error(`Demo failed: ${summary.failures.join(', ')}; see ${summary.out}/summary.json`)
  }

  @Command({
    command: 'agent',
    description: 'Talk to the editing agent: open an image (or continue a session) and type instructions line by line',
    options: [
      { flags: '--image <path>', required: false },
      { flags: '--session <id>', required: false },
      { flags: '--instruction <text>', required: false },
      { flags: '--owner <local:name>', required: false },
      { flags: '--out <dir>', required: false },
      { flags: '--timeout-ms <ms>', required: false },
    ],
  })
  public async agent(raw: unknown): Promise<void> {
    const options = { ...agentOptions.parse(raw), input: process.stdin, output: process.stdout }
    const { owner, ...rest } = options
    const summary = await new AgentChat({ commandBus: this.commandBus, queryBus: this.queryBus }, { ...rest, ownerId: owner }).run()
    this.logger.info(summary, 'Agent dialogue finished')
  }

  @Command({ command: 'health', description: 'Check PostgreSQL, RabbitMQ, and the ML service' })
  public async health(): Promise<void> {
    const report = await this.queryBus.execute<CheckHealthQuery, HealthReport>(new CheckHealthQuery())
    this.logger.info(report, 'Health report')
    if (!report.database || !report.rabbitmq) throw new Error('Required dependencies are unavailable')
  }

  @Command({ command: 'jobs:recover', description: 'Retry jobs with expired leases and republish stuck queued jobs' })
  public async recover(): Promise<void> {
    const totals = await this.commandBus.execute<RecoverJobsCommand, Record<RecoveryOutcome, number>>(new RecoverJobsCommand())
    this.logger.info(totals, 'Job recovery finished')
  }
}
