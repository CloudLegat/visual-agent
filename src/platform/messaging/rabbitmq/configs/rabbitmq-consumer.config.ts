import { Injectable } from '@nestjs/common'
import { Transport, type MicroserviceOptions, type RmqOptions } from '@nestjs/microservices'

import type { MicroserviceConfig } from '@/platform/messaging/types/microservice-config'

import { RabbitMQServer } from '@/platform/messaging/rabbitmq/rabbitmq-server'

import { RabbitMQConsumerEnv } from './envs/rabbitmq.env'
import { RabbitMQQueueOptions, UNKNOWN_MESSAGE } from './rabbitmq-queue-options'

export interface ConsumerSubscription {
  patterns: Readonly<Record<string, string>>
  prefetch: number
  queue: string
  url: string
}

export type RabbitMQMicroserviceConfig = MicroserviceConfig & { options: MicroserviceOptions & { strategy: RabbitMQServer } }

export function createRabbitMQMicroservice({ patterns, prefetch, queue, url }: ConsumerSubscription): RabbitMQMicroserviceConfig {
  const options: NonNullable<RmqOptions['options']> = {
    deserializer: {
      deserialize: (data: unknown, properties: { routingKey?: unknown } | undefined) => {
        const key = properties?.routingKey
        const pattern = typeof key === 'string' ? patterns[key] ?? UNKNOWN_MESSAGE : UNKNOWN_MESSAGE

        return { data, pattern }
      },
    },
    noAck: false,
    prefetchCount: prefetch,
    queue,
    queueOptions: RabbitMQQueueOptions,
    socketOptions: { heartbeatIntervalInSeconds: 10, reconnectTimeInSeconds: 2 },
    urls: [url],
  }

  return { name: queue, options: { options, strategy: new RabbitMQServer(options), transport: Transport.RMQ } }
}

@Injectable()
export class RabbitMQConsumerConfig {
  public readonly prefetch: number
  public readonly url: string

  public constructor(env: RabbitMQConsumerEnv) {
    this.prefetch = env.RABBITMQ_PREFETCH
    this.url = env.RABBITMQ_CONSUMER_URL
  }
}
