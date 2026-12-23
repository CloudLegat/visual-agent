import { createZodDto } from 'nestjs-zod'
import { z } from 'zod'

const amqpUrl = z.url({ protocol: /^amqps?$/ })

export class RabbitMQConsumerEnv extends createZodDto(z.object({
  RABBITMQ_CONSUMER_URL: amqpUrl,
  RABBITMQ_PREFETCH: z.coerce.number().int().min(1).max(100).default(1),
})) {}

export class RabbitMQTelegramEnv extends createZodDto(z.object({
  RABBITMQ_TELEGRAM_URL: amqpUrl,
})) {}

export class RabbitMQPublisherEnv extends createZodDto(z.object({
  RABBITMQ_OUTBOX_URL: amqpUrl,
})) {}
