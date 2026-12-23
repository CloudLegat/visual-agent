import type { RmqContext } from '@nestjs/microservices'
import type { Channel, Message } from 'amqplib'

export const rmqMessage = (context: RmqContext): Message => context.getMessage() as unknown as Message

export const rmqAck = (context: RmqContext): void => {
  const channel = context.getChannelRef() as Channel
  channel.ack(rmqMessage(context))
}

export const rmqNack = ({ context, requeue }: { context: RmqContext, requeue: boolean }): void => {
  const channel = context.getChannelRef() as Channel
  channel.nack(rmqMessage(context), false, requeue)
}
