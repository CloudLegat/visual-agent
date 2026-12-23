import type { Channel, Message } from 'amqplib'

import { ServerRMQ } from '@nestjs/microservices'

export class RabbitMQServer extends ServerRMQ {
  private subscription: { channel: Channel, ready: boolean } | undefined

  public get isReady(): boolean {
    return this.subscription?.ready === true
  }

  public override async setupChannel(channel: Channel, callback: () => void): Promise<void> {
    const subscription = { channel, ready: false }
    this.subscription = subscription
    channel.once('close', () => {
      if (this.subscription === subscription) this.subscription = undefined
    })
    await super.setupChannel(channel, () => undefined)
    // Nest calls its setup callback before RabbitMQ confirms the subscription.
    await channel.checkQueue(this.queue)
    subscription.ready = true
    callback()
  }

  public override async close(): Promise<void> {
    this.subscription = undefined
    await super.close()
  }

  public override async handleMessage(message: Record<string, unknown> | null, channel: Channel): Promise<void> {
    if (message === null) {
      if (this.subscription?.channel === channel) this.subscription = undefined

      return
    }

    // Nest passes properties to the deserializer without the delivery fields.
    const incoming = message as unknown as Message
    const properties = { ...incoming.properties, routingKey: incoming.fields.routingKey }
    await super.handleMessage({ ...incoming, properties }, channel)
  }
}
