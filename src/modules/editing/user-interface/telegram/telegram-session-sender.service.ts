import { Injectable } from '@nestjs/common'
import { QueryBus } from '@nestjs/cqrs'

import type { AssetContent, SessionView } from '@/modules/editing/application/ports/session-read.port'

import { GetAssetQuery } from '@/modules/editing/application/queries/get-asset.query'
import { GetLatestSessionQuery } from '@/modules/editing/application/queries/get-latest-session.query'
import { GetSessionQuery } from '@/modules/editing/application/queries/get-session.query'
import { TelegramBotApiAdapter } from '@/modules/editing/infrastructure/telegram/telegram-bot-api.adapter'

import { sessionKeyboard } from './telegram.presenter'

export interface SessionImageRequest {
  caption: string
  expectedVersion?: number
  ownerId: string
  sessionId: string
}

@Injectable()
export class TelegramSessionSender {
  public constructor(
    private readonly queryBus: QueryBus,
    private readonly api: TelegramBotApiAdapter,
  ) {}

  public async sendSession(chatId: number, request: SessionImageRequest): Promise<boolean> {
    const view = await this.view(request)
    if (view === null || (request.expectedVersion !== undefined && view.version !== request.expectedVersion)) return false
    const assetId = view.selection?.overlay?.id ?? view.image.id
    const asset = await this.queryBus.execute<GetAssetQuery, AssetContent | null>(new GetAssetQuery(request.ownerId, assetId))
    if (asset === null) throw new Error(`Asset ${assetId} is missing`)
    await this.api.sendImage(chatId, { bytes: asset.bytes, caption: request.caption, keyboard: sessionKeyboard(view), mime: asset.mime })

    return true
  }

  public async latestSession(ownerId: string): Promise<string | null> {
    return this.queryBus.execute<GetLatestSessionQuery, string | null>(new GetLatestSessionQuery(ownerId))
  }

  public async sendText(chatId: number, request: { ownerId: string, sessionId: string, text: string }): Promise<void> {
    const view = await this.view(request)
    await this.api.sendText(chatId, { keyboard: view === null ? undefined : sessionKeyboard(view), text: request.text })
  }

  private async view({ ownerId, sessionId }: { ownerId: string, sessionId: string }): Promise<SessionView | null> {
    return this.queryBus.execute<GetSessionQuery, SessionView | null>(new GetSessionQuery(ownerId, sessionId))
  }
}
