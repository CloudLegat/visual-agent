import { Err, Ok, type Result } from 'oxide.ts'

import { InvalidOwnerError } from './errors/invalid-owner.error'

export type OwnerChannel = 'local' | 'telegram'

const ownerPattern = /^(local|telegram):([\w.-]{1,48})$/

export class Owner {
  private constructor(public readonly channel: OwnerChannel, public readonly subject: string) {}

  public get id(): string {
    return `${this.channel}:${this.subject}`
  }

  public static parse(id: string): Result<Owner, InvalidOwnerError> {
    const match = ownerPattern.exec(id)
    const [, channel, subject] = match ?? []
    if (channel !== 'local' && channel !== 'telegram') return Err(new InvalidOwnerError())

    return Ok(new Owner(channel, subject ?? ''))
  }

  public static telegram(userId: number): Owner {
    return new Owner('telegram', String(userId))
  }
}
