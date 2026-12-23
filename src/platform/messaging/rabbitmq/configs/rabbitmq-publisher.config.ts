import { Injectable } from '@nestjs/common'

import { RabbitMQPublisherEnv } from './envs/rabbitmq.env'

@Injectable()
export class RabbitMQPublisherConfig {
  public readonly url: string

  public constructor(env: RabbitMQPublisherEnv) {
    this.url = env.RABBITMQ_OUTBOX_URL
  }
}
