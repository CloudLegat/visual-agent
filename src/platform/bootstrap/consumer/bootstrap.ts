import type { INestMicroservice } from '@nestjs/common'

import { EDIT_JOB_PATTERNS } from '@/modules/editing/infrastructure/messaging/edit-jobs.controller'
import { RabbitMQConsumerEnv } from '@/platform/messaging/rabbitmq/configs/envs/rabbitmq.env'
import { createRabbitMQMicroservice } from '@/platform/messaging/rabbitmq/configs/rabbitmq-consumer.config'
import { EDIT_JOBS_QUEUE } from '@/platform/messaging/rabbitmq/configs/rabbitmq-queue-options'

import { startMicroservice } from '../start-microservice'

export const start = async (envs: NodeJS.ProcessEnv): Promise<INestMicroservice> => {
  const env = RabbitMQConsumerEnv.schema.parse(envs)
  const rabbitmq = createRabbitMQMicroservice({
    patterns: EDIT_JOB_PATTERNS, prefetch: env.RABBITMQ_PREFETCH, queue: EDIT_JOBS_QUEUE, url: env.RABBITMQ_CONSUMER_URL,
  })

  return startMicroservice({ envs, mode: 'consumer' }, rabbitmq)
}
