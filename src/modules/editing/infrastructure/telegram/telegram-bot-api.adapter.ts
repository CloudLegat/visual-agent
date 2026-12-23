import { Injectable } from '@nestjs/common'
import { z } from 'zod'

import { TelegramApiError } from './telegram-api.error'
import { type InlineKeyboard, type TelegramUpdate, telegramUpdateSchema } from './telegram-update.dto'
import { TelegramConfig } from './telegram.config'

const envelopeSchema = z.object({ description: z.string().optional(), ok: z.boolean(), result: z.unknown() })
const fileSchema = z.object({ file_path: z.string().min(1) })
const updateIdSchema = z.object({ update_id: z.number().int() })
const MAX_PHOTO_BYTES = 10 * 1024 * 1024

export interface OutgoingImage {
  bytes: Buffer
  caption: string
  keyboard?: InlineKeyboard | undefined
  mime: string
}

export interface ReceivedUpdates {
  nextOffset: number | undefined
  updates: TelegramUpdate[]
}

function markup(keyboard: InlineKeyboard | undefined): { reply_markup?: string } {
  return keyboard === undefined ? {} : { reply_markup: JSON.stringify({ inline_keyboard: keyboard }) }
}

function extension(mime: string): string {
  return mime.split('/')[1] ?? 'png'
}

@Injectable()
export class TelegramBotApiAdapter {
  public constructor(private readonly config: TelegramConfig) {}

  public async answerCallback(callbackId: string, text?: string): Promise<void> {
    await this.call('answerCallbackQuery', { body: { callback_query_id: callbackId, ...(text === undefined ? {} : { text }) } })
  }

  public async download(fileId: string): Promise<Buffer> {
    const file = fileSchema.safeParse(await this.call('getFile', { body: { file_id: fileId } })).data
    if (file === undefined) throw new TelegramApiError(502, 'getFile returned no file path')
    const response = await fetch(`${this.config.apiBaseUrl}/file/bot${this.config.token}/${file.file_path}`, { signal: AbortSignal.timeout(60_000) })
      .catch(() => { throw new TelegramApiError(0, 'File download transport failed') })
    if (!response.ok) throw new TelegramApiError(response.status, 'File download failed')
    const bytes = await response.arrayBuffer().catch(() => { throw new TelegramApiError(0, 'File download interrupted') })

    return Buffer.from(bytes)
  }

  public async receive(offset: number | undefined, signal: AbortSignal): Promise<ReceivedUpdates> {
    const timeout = this.config.pollTimeoutSec
    const raw = z.array(z.unknown()).parse(await this.call('getUpdates', {
      body: { allowed_updates: ['message', 'callback_query'], timeout, ...(offset === undefined ? {} : { offset }) },
      signal: AbortSignal.any([signal, AbortSignal.timeout((timeout + 15) * 1000)]),
    }))
    const ids = raw.flatMap((item) => updateIdSchema.safeParse(item).data?.update_id ?? [])
    const updates = raw.flatMap((item) => telegramUpdateSchema.safeParse(item).data ?? [])

    return { nextOffset: ids.length === 0 ? offset : Math.max(...ids) + 1, updates }
  }

  public async sendImage(chatId: number, image: OutgoingImage): Promise<void> {
    const method = image.bytes.byteLength > MAX_PHOTO_BYTES ? 'sendDocument' : 'sendPhoto'
    const form = new FormData()
    form.set('chat_id', String(chatId))
    form.set('caption', image.caption)
    const { reply_markup: replyMarkup } = markup(image.keyboard)
    if (replyMarkup !== undefined) form.set('reply_markup', replyMarkup)
    form.set(method === 'sendPhoto' ? 'photo' : 'document', new Blob([image.bytes], { type: image.mime }), `image.${extension(image.mime)}`)
    await this.call(method, { form })
  }

  public async sendText(chatId: number, message: { keyboard?: InlineKeyboard | undefined, text: string }): Promise<void> {
    await this.call('sendMessage', { body: { chat_id: chatId, text: message.text, ...markup(message.keyboard) } })
  }

  private async call(method: string, request: { body?: object, form?: FormData, signal?: AbortSignal }): Promise<unknown> {
    const response = await fetch(`${this.config.apiBaseUrl}/bot${this.config.token}/${method}`, {
      method: 'POST',
      signal: request.signal ?? AbortSignal.timeout(60_000),
      ...(request.form === undefined
        ? { body: JSON.stringify(request.body ?? {}), headers: { 'Content-Type': 'application/json' } }
        : { body: request.form }),
    }).catch(() => { throw new TelegramApiError(0, `${method} transport failed`) })
    const envelope = envelopeSchema.safeParse(await response.json().catch(() => null))
    if (!envelope.success) throw new TelegramApiError(response.status, `Unexpected ${method} response`)
    if (!envelope.data.ok) throw new TelegramApiError(response.status, envelope.data.description ?? method)

    return envelope.data.result
  }
}
