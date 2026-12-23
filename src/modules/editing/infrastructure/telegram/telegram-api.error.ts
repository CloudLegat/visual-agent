export class TelegramApiError extends Error {
  public constructor(public readonly status: number, description: string) {
    super(`Telegram Bot API ${String(status)}: ${description}`)
    this.name = 'TelegramApiError'
  }

  public get permanent(): boolean {
    return this.status >= 400 && this.status < 500 && this.status !== 429
  }
}
