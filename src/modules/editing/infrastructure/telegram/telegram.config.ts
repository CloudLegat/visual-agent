import { Injectable } from '@nestjs/common'

import type { NotificationRoute } from '@/modules/editing/domain/notification-route'

import { TelegramEnv } from './envs/telegram.env'

@Injectable()
export class TelegramConfig {
  public readonly apiBaseUrl: string
  public readonly notifyRoute: NotificationRoute
  public readonly pollTimeoutSec: number
  public readonly token: string

  public constructor(env: TelegramEnv) {
    this.apiBaseUrl = env.TELEGRAM_API_BASE_URL.replace(/\/+$/, '')
    this.notifyRoute = env.TELEGRAM_NOTIFY_ROUTE
    this.pollTimeoutSec = env.TELEGRAM_POLL_TIMEOUT_SEC
    this.token = env.TELEGRAM_BOT_TOKEN
  }
}
