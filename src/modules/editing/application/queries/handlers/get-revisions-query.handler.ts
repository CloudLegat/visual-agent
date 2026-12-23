import { Inject } from '@nestjs/common'
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs'

import type { RevisionView, SessionReadPort } from '@/modules/editing/application/ports/session-read.port'

import { SESSION_READ_PORT } from '@/modules/editing/application/ports/session-read.port'
import { GetRevisionsQuery } from '@/modules/editing/application/queries/get-revisions.query'

@QueryHandler(GetRevisionsQuery)
export class GetRevisionsQueryHandler implements IQueryHandler<GetRevisionsQuery, RevisionView[] | null> {
  public constructor(@Inject(SESSION_READ_PORT) private readonly reader: SessionReadPort) {}

  public async execute({ ownerId, sessionId }: GetRevisionsQuery): Promise<RevisionView[] | null> {
    return this.reader.revisions({ ownerId, sessionId })
  }
}
