import type { Options } from 'amqplib'

export const RABBITMQ_PUBLISHER_PORT = Symbol('RABBITMQ_PUBLISHER_PORT')

export interface ConfirmedPublication {
  body: Buffer
  exchange: string
  options: Options.Publish
  routingKey: string
}

export interface RabbitMQPublisherPort {
  publish(publications: ConfirmedPublication[]): Promise<void>
}
