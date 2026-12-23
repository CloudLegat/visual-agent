import type { Provider, Type } from '@nestjs/common'

import { DynamicModule, Module } from '@nestjs/common'
import { CqrsModule } from '@nestjs/cqrs'

import type { BootstrapMode } from '@/platform/bootstrap/types/bootstrap-mode'
import type { CreateModuleParams } from '@/platform/bootstrap/types/create-module-params'

import { AgentTurnRunner } from '@/modules/editing/application/agent/agent-turn-runner'
import { ProcessEditJobCommandHandler } from '@/modules/editing/application/commands/handlers/process-edit-job-command.handler'
import { RecordDeliveryCommandHandler } from '@/modules/editing/application/commands/handlers/record-delivery-command.handler'
import { RecoverJobsCommandHandler } from '@/modules/editing/application/commands/handlers/recover-jobs-command.handler'
import { RequestEditCommandHandler } from '@/modules/editing/application/commands/handlers/request-edit-command.handler'
import { StartSessionCommandHandler } from '@/modules/editing/application/commands/handlers/start-session-command.handler'
import { SubmitInstructionCommandHandler } from '@/modules/editing/application/commands/handlers/submit-instruction-command.handler'
import { UndoRevisionCommandHandler } from '@/modules/editing/application/commands/handlers/undo-revision-command.handler'
import { AGENT_RUNTIME_PORT } from '@/modules/editing/application/ports/agent-runtime.port'
import { AGENT_SETTINGS_PORT } from '@/modules/editing/application/ports/agent-settings.port'
import { DELIVERY_LOG_PORT } from '@/modules/editing/application/ports/delivery-log.port'
import { EDITING_METRICS_PORT } from '@/modules/editing/application/ports/editing-metrics.port'
import { EDITING_SETTINGS_PORT } from '@/modules/editing/application/ports/editing-settings.port'
import { EDITING_STORE_PORT } from '@/modules/editing/application/ports/editing-store.port'
import { IMAGE_CODEC_PORT } from '@/modules/editing/application/ports/image-codec.port'
import { LIBRARY_PORT } from '@/modules/editing/application/ports/library.port'
import { ML_EDIT_PORT } from '@/modules/editing/application/ports/ml-edit.port'
import { SESSION_READ_PORT } from '@/modules/editing/application/ports/session-read.port'
import { SYSTEM_HEALTH_PORT } from '@/modules/editing/application/ports/system-health.port'
import { CheckHealthQueryHandler } from '@/modules/editing/application/queries/handlers/check-health-query.handler'
import { GetAssetQueryHandler } from '@/modules/editing/application/queries/handlers/get-asset-query.handler'
import { GetJobQueryHandler } from '@/modules/editing/application/queries/handlers/get-job-query.handler'
import { GetLatestSessionQueryHandler } from '@/modules/editing/application/queries/handlers/get-latest-session-query.handler'
import { GetRevisionsQueryHandler } from '@/modules/editing/application/queries/handlers/get-revisions-query.handler'
import { GetSessionQueryHandler } from '@/modules/editing/application/queries/handlers/get-session-query.handler'
import { IsDeliveredQueryHandler } from '@/modules/editing/application/queries/handlers/is-delivered-query.handler'
import { AgentRuntimeConfig } from '@/modules/editing/infrastructure/agent/agent-runtime.config'
import { AgentRuntimeEnv } from '@/modules/editing/infrastructure/agent/envs/agent-runtime.env'
import { HttpAgentRuntimeAdapter } from '@/modules/editing/infrastructure/agent/http-agent-runtime.adapter'
import { ImageCodecAdapter } from '@/modules/editing/infrastructure/agent/image-codec.adapter'
import { EditingSettingsAdapter } from '@/modules/editing/infrastructure/configs/editing-settings.adapter'
import { EditingEnv, MlEnv } from '@/modules/editing/infrastructure/configs/envs/editing.env'
import { MlConfig } from '@/modules/editing/infrastructure/configs/ml.config'
import { SystemHealthAdapter } from '@/modules/editing/infrastructure/configs/system-health.adapter'
import { DeliveryLogAdapter } from '@/modules/editing/infrastructure/database/delivery-log.adapter'
import { EditingStoreAdapter } from '@/modules/editing/infrastructure/database/editing-store.adapter'
import { LibraryAdapter } from '@/modules/editing/infrastructure/database/library.adapter'
import { SessionReadAdapter } from '@/modules/editing/infrastructure/database/session-read.adapter'
import { EditJobEntity } from '@/modules/editing/infrastructure/database/typeorm/entities/edit-job.entity'
import { OutboxEventEntity } from '@/modules/editing/infrastructure/database/typeorm/entities/outbox-event.entity'
import { EditJobsController } from '@/modules/editing/infrastructure/messaging/edit-jobs.controller'
import { JobRecoveryService } from '@/modules/editing/infrastructure/messaging/job-recovery.service'
import { OutboxRelayService } from '@/modules/editing/infrastructure/messaging/outbox-relay.service'
import { PrometheusEditingMetricsAdapter } from '@/modules/editing/infrastructure/metrics/prometheus-editing-metrics.adapter'
import { HttpMlEditAdapter } from '@/modules/editing/infrastructure/ml/http-ml-edit.adapter'
import { TelegramEnv } from '@/modules/editing/infrastructure/telegram/envs/telegram.env'
import { TelegramBotApiAdapter } from '@/modules/editing/infrastructure/telegram/telegram-bot-api.adapter'
import { TelegramConfig } from '@/modules/editing/infrastructure/telegram/telegram.config'
import { EditingCommand } from '@/modules/editing/user-interface/cli/editing.command'
import { TelegramNotificationsController } from '@/modules/editing/user-interface/telegram/telegram-notifications.controller'
import { TelegramPollerService } from '@/modules/editing/user-interface/telegram/telegram-poller.service'
import { TelegramSessionSender } from '@/modules/editing/user-interface/telegram/telegram-session-sender.service'
import { TelegramUpdatesService } from '@/modules/editing/user-interface/telegram/telegram-updates.service'
import { ZodConfigModule } from '@/platform/config/zod-config.module'
import { DatabaseModule } from '@/platform/database/database.module'
import { RabbitMQConsumerEnv, RabbitMQPublisherEnv } from '@/platform/messaging/rabbitmq/configs/envs/rabbitmq.env'
import { RabbitMQConsumerConfig } from '@/platform/messaging/rabbitmq/configs/rabbitmq-consumer.config'
import { RabbitMQPublisherConfig } from '@/platform/messaging/rabbitmq/configs/rabbitmq-publisher.config'
import { RabbitMQPublisher } from '@/platform/messaging/rabbitmq/rabbitmq-publisher'
import { RABBITMQ_PUBLISHER_PORT } from '@/platform/messaging/rabbitmq/rabbitmq-publisher.port'
import { PrometheusMetricsModule } from '@/platform/metrics/prometheus/prometheus-metrics.module'

const requests: Provider[] = [
  GetLatestSessionQueryHandler, RequestEditCommandHandler, StartSessionCommandHandler, SubmitInstructionCommandHandler, UndoRevisionCommandHandler,
]

const providers: Record<BootstrapMode, Provider[]> = {
  cli: [
    ...requests,
    { provide: SYSTEM_HEALTH_PORT, useClass: SystemHealthAdapter },
    CheckHealthQueryHandler,
    EditingCommand,
    RecoverJobsCommandHandler,
  ],
  consumer: [
    { provide: AGENT_RUNTIME_PORT, useClass: HttpAgentRuntimeAdapter },
    { provide: AGENT_SETTINGS_PORT, useExisting: EditingSettingsAdapter },
    { provide: IMAGE_CODEC_PORT, useClass: ImageCodecAdapter },
    { provide: ML_EDIT_PORT, useClass: HttpMlEditAdapter },
    { provide: LIBRARY_PORT, useClass: LibraryAdapter },
    AgentTurnRunner,
    { provide: RABBITMQ_PUBLISHER_PORT, useClass: RabbitMQPublisher },
    JobRecoveryService,
    OutboxRelayService,
    ProcessEditJobCommandHandler,
    RecoverJobsCommandHandler,
  ],
  mcp: requests,
  telegram: [
    ...requests,
    { provide: DELIVERY_LOG_PORT, useClass: DeliveryLogAdapter },
    IsDeliveredQueryHandler,
    RecordDeliveryCommandHandler,
    TelegramBotApiAdapter,
    TelegramPollerService,
    TelegramSessionSender,
    TelegramUpdatesService,
  ],
  web: [...requests, GetRevisionsQueryHandler],
}

const controllers: Record<BootstrapMode, Type[]> = {
  cli: [],
  consumer: [EditJobsController],
  mcp: [],
  telegram: [TelegramNotificationsController],
  web: [],
}

const configs: Record<BootstrapMode, Pick<Parameters<typeof ZodConfigModule.forFeature>[0], 'configs' | 'zodEnvs'>> = {
  cli: { configs: [MlConfig, RabbitMQConsumerConfig], zodEnvs: [MlEnv, RabbitMQConsumerEnv] },
  consumer: { configs: [AgentRuntimeConfig, MlConfig, RabbitMQPublisherConfig], zodEnvs: [AgentRuntimeEnv, MlEnv, RabbitMQPublisherEnv] },
  mcp: { configs: [], zodEnvs: [] },
  telegram: { configs: [TelegramConfig], zodEnvs: [TelegramEnv] },
  web: { configs: [], zodEnvs: [] },
}

@Module({})
export class EditingModule {
  public static forRootAsync({ envs, mode }: CreateModuleParams): DynamicModule {
    return {
      controllers: controllers[mode],
      imports: [
        CqrsModule,
        DatabaseModule.forFeature([EditJobEntity, OutboxEventEntity]),
        PrometheusMetricsModule,
        ZodConfigModule.forFeature({
          configs: [EditingSettingsAdapter, ...configs[mode].configs],
          source: envs,
          zodEnvs: [EditingEnv, ...configs[mode].zodEnvs],
        }),
      ],
      module: EditingModule,
      providers: [
        { provide: EDITING_METRICS_PORT, useClass: PrometheusEditingMetricsAdapter },
        { provide: EDITING_SETTINGS_PORT, useExisting: EditingSettingsAdapter },
        { provide: EDITING_STORE_PORT, useClass: EditingStoreAdapter },
        { provide: SESSION_READ_PORT, useClass: SessionReadAdapter },
        GetAssetQueryHandler,
        GetJobQueryHandler,
        GetSessionQueryHandler,
        ...providers[mode],
      ],
    }
  }
}
