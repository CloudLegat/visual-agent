import { Inject } from '@nestjs/common'
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs'

import type { AssetContent, SessionReadPort } from '@/modules/editing/application/ports/session-read.port'

import { SESSION_READ_PORT } from '@/modules/editing/application/ports/session-read.port'
import { GetAssetQuery } from '@/modules/editing/application/queries/get-asset.query'

@QueryHandler(GetAssetQuery)
export class GetAssetQueryHandler implements IQueryHandler<GetAssetQuery, AssetContent | null> {
  public constructor(@Inject(SESSION_READ_PORT) private readonly reader: SessionReadPort) {}

  public async execute({ assetId, ownerId }: GetAssetQuery): Promise<AssetContent | null> {
    return this.reader.asset({ assetId, ownerId })
  }
}
