import { Inject } from '@nestjs/common'
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs'

import type { JobView, SessionReadPort } from '@/modules/editing/application/ports/session-read.port'

import { SESSION_READ_PORT } from '@/modules/editing/application/ports/session-read.port'
import { GetJobQuery } from '@/modules/editing/application/queries/get-job.query'

@QueryHandler(GetJobQuery)
export class GetJobQueryHandler implements IQueryHandler<GetJobQuery, JobView | null> {
  public constructor(@Inject(SESSION_READ_PORT) private readonly reader: SessionReadPort) {}

  public async execute({ jobId, ownerId }: GetJobQuery): Promise<JobView | null> {
    return this.reader.job({ jobId, ownerId })
  }
}
