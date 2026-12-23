import { Inject } from '@nestjs/common'
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs'

import type { SessionReadPort, SessionView } from '@/modules/editing/application/ports/session-read.port'

import { SESSION_READ_PORT } from '@/modules/editing/application/ports/session-read.port'
import { GetSessionQuery } from '@/modules/editing/application/queries/get-session.query'

@QueryHandler(GetSessionQuery)
export class GetSessionQueryHandler implements IQueryHandler<GetSessionQuery, SessionView | null> {
  public constructor(@Inject(SESSION_READ_PORT) private readonly reader: SessionReadPort) {}

  public async execute({ ownerId, sessionId }: GetSessionQuery): Promise<SessionView | null> {
    return this.reader.session({ ownerId, sessionId })
  }
}
