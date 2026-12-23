import type { INestMicroservice } from '@nestjs/common'

import { TelegramRouteEnv } from '@/modules/editing/infrastructure/telegram/envs/telegram.env'
import { notificationSubscription } from '@/modules/editing/user-interface/telegram/telegram-notifications.controller'
import { RabbitMQTelegramEnv } from '@/platform/messaging/rabbitmq/configs/envs/rabbitmq.env'
import { createRabbitMQMicroservice } from '@/platform/messaging/rabbitmq/configs/rabbitmq-consumer.config'

import { startMicroservice } from '../start-microservice'

export const start = async (envs: NodeJS.ProcessEnv): Promise<INestMicroservice> => {
  const env = RabbitMQTelegramEnv.schema.parse(envs)
  const subscription = notificationSubscription(TelegramRouteEnv.schema.parse(envs).TELEGRAM_NOTIFY_ROUTE)
  const rabbitmq = createRabbitMQMicroservice({ ...subscription, prefetch: 1, url: env.RABBITMQ_TELEGRAM_URL })

  return startMicroservice({ envs, mode: 'telegram' }, rabbitmq)
}
