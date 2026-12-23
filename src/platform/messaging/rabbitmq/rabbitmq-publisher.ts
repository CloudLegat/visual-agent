import type { ChannelModel, ConfirmChannel, Message } from 'amqplib'

import { Duplex } from 'node:stream'
import { setTimeout } from 'node:timers/promises'

import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common'
import { connect } from 'amqplib'

import type { ConfirmedPublication, RabbitMQPublisherPort } from './rabbitmq-publisher.port'

import { RabbitMQPublisherConfig } from './configs/rabbitmq-publisher.config'

interface Session {
  channel: ConfirmChannel
  connection: ChannelModel
}

const logger = new Logger('RabbitMQPublisher')
const sessionClosed = new Error('AMQP publisher session closed')
const SESSION_TIMEOUT_MS = 3_000
const CONFIRM_TIMEOUT_MS = 10_000

async function within<Output>(operation: Promise<Output>, { message, timeoutMs }: { message: string, timeoutMs: number }): Promise<Output> {
  const timeout = new AbortController()
  try {
    return await Promise.race([
      operation,
      setTimeout(timeoutMs, undefined, { ref: false, signal: timeout.signal }).then(() => { throw new Error(message) }),
    ])
  } finally {
    timeout.abort()
  }
}

function dropConnection(connection: ChannelModel): void {
  // The close handshake can stall on the same socket as the publish confirms.
  const stream: unknown = Reflect.get(connection.connection, 'stream')
  if (stream instanceof Duplex) stream.destroy(sessionClosed)
  else void connection.close().catch(() => undefined)
}

async function openSession(url: string): Promise<Session> {
  const connection = await connect(url, { timeout: SESSION_TIMEOUT_MS })
  connection.on('error', (error: unknown) => {
    if (error !== sessionClosed) logger.warn({ err: error, message: 'AMQP publisher connection failed' })
  })

  try {
    const channel = await within(connection.createConfirmChannel(), { message: 'AMQP confirm channel setup timed out', timeoutMs: SESSION_TIMEOUT_MS })
    channel.on('error', (error: unknown) => { logger.warn({ err: error, message: 'AMQP publisher channel failed' }) })

    return { channel, connection }
  } catch (error) {
    dropConnection(connection)
    throw error
  }
}

async function closeSession({ channel, connection }: Session): Promise<void> {
  try {
    await within(channel.close().catch(() => undefined).then(() => connection.close()), { message: 'AMQP publisher close timed out', timeoutMs: SESSION_TIMEOUT_MS })
  } catch {
    dropConnection(connection)
  }
}

const publishConfirmed = async (
  channel: ConfirmChannel,
  publications: ConfirmedPublication[],
): Promise<void> => {
  const unrouted: string[] = []
  const returned = (message: Message): void => {
    unrouted.push(message.fields.routingKey)
  }

  channel.on('return', returned)

  try {
    for (const publication of publications) {
      channel.publish(publication.exchange, publication.routingKey, publication.body, {
        ...publication.options,
        mandatory: true,
        ...(publication.options.deliveryMode === undefined ? { persistent: true } : {}),
      })
    }

    await within(channel.waitForConfirms(), { message: 'AMQP publish confirms timed out', timeoutMs: CONFIRM_TIMEOUT_MS })
    if (unrouted.length > 0) throw new Error(`Unroutable AMQP publications: ${unrouted.join(', ')}`)
  } finally {
    channel.off('return', returned)
  }
}

@Injectable()
export class RabbitMQPublisher implements OnModuleDestroy, RabbitMQPublisherPort {
  private session: Promise<Session> | undefined
  private pending: Promise<void> = Promise.resolve()
  private closed = false

  public constructor(@Inject(RabbitMQPublisherConfig) private readonly config: RabbitMQPublisherConfig) {}

  public async publish(publications: ConfirmedPublication[]): Promise<void> {
    if (this.closed) throw new Error('Publisher is closing')

    // Only one batch may own the mandatory-return listener on a channel.
    const confirmed = this.pending.then(async () => {
      if (this.closed) throw new Error('Publisher is closing')
      const session = await this.open()
      try {
        await publishConfirmed(session.channel, publications)
      } catch (error) {
        this.session = undefined
        dropConnection(session.connection)
        throw error
      }
    })
    this.pending = confirmed.catch(() => undefined)

    return confirmed
  }

  public async onModuleDestroy(): Promise<void> {
    this.closed = true
    const session = this.session
    if (session !== undefined) await session.then(closeSession, () => undefined)
    await this.pending
  }

  private async open(): Promise<Session> {
    if (this.session !== undefined) return this.session
    const session = openSession(this.config.url)
    this.session = session

    const forget = (): void => {
      if (this.session === session) this.session = undefined
    }

    try {
      const client = await session
      client.connection.once('close', forget)
      client.channel.once('close', () => {
        forget()
        void client.connection.close().catch(() => undefined)
      })

      return client
    } catch (error) {
      forget()
      throw error
    }
  }
}
