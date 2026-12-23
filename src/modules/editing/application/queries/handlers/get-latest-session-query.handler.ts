import { Inject } from '@nestjs/common'
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs'

import type { SessionReadPort } from '@/modules/editing/application/ports/session-read.port'

import { SESSION_READ_PORT } from '@/modules/editing/application/ports/session-read.port'
import { GetLatestSessionQuery } from '@/modules/editing/application/queries/get-latest-session.query'

@QueryHandler(GetLatestSessionQuery)
export class GetLatestSessionQueryHandler implements IQueryHandler<GetLatestSessionQuery, string | null> {
  public constructor(@Inject(SESSION_READ_PORT) private readonly reader: SessionReadPort) {}

  public async execute({ ownerId }: GetLatestSessionQuery): Promise<string | null> {
    return this.reader.latestSession(ownerId)
  }
}
