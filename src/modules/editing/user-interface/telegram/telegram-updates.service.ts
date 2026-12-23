import type { Result } from 'oxide.ts'

import { Inject, Injectable } from '@nestjs/common'
import { CommandBus } from '@nestjs/cqrs'
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino'

import type { StartSessionError } from '@/modules/editing/application/commands/handlers/start-session-command.handler'
import type { SubmitInstructionError, SubmitOutcome } from '@/modules/editing/application/commands/handlers/submit-instruction-command.handler'
import type { EditRequest } from '@/modules/editing/application/commands/request-edit.command'
import type { EditingMetricsPort } from '@/modules/editing/application/ports/editing-metrics.port'
import type { InitialAction, QueuedJob, StartedSession } from '@/modules/editing/application/ports/editing-store.port'
import type { TelegramCallback, TelegramMessage, TelegramUpdate } from '@/modules/editing/infrastructure/telegram/telegram-update.dto'

import { unlockedReply } from '@/modules/editing/application/agent/agent-reply'
import { RequestEditCommand } from '@/modules/editing/application/commands/request-edit.command'
import { StartSessionCommand } from '@/modules/editing/application/commands/start-session.command'
import { SubmitInstructionCommand } from '@/modules/editing/application/commands/submit-instruction.command'
import { UndoRevisionCommand } from '@/modules/editing/application/commands/undo-revision.command'
import { ImageTooLargeError } from '@/modules/editing/application/errors/image-too-large.error'
import { InvalidInstructionError } from '@/modules/editing/application/errors/invalid-instruction.error'
import { EDITING_METRICS_PORT } from '@/modules/editing/application/ports/editing-metrics.port'
import { MAX_IMAGE_BYTES } from '@/modules/editing/domain/image-format'
import { Owner } from '@/modules/editing/domain/owner'
import { TelegramApiError } from '@/modules/editing/infrastructure/telegram/telegram-api.error'
import { TelegramBotApiAdapter } from '@/modules/editing/infrastructure/telegram/telegram-bot-api.adapter'
import { TelegramConfig } from '@/modules/editing/infrastructure/telegram/telegram.config'
import { agentErrorText, agentTexts } from '@/modules/editing/user-interface/agent/agent-texts'

import { type CallbackData, decodeCallback } from './telegram-callback-data'
import { TelegramSessionSender } from './telegram-session-sender.service'
import { commandErrorText, progress, texts } from './telegram.presenter'

type IncomingFile = { fileId: string, size: number } | 'none' | 'unsupported'

function incomingFile(message: TelegramMessage): IncomingFile {
  const photo = message.photo?.at(-1)
  if (photo !== undefined) return { fileId: photo.file_id, size: photo.file_size ?? 0 }
  if (message.document === undefined) return 'none'
  const isImage = message.document.mime_type?.startsWith('image/') === true

  return isImage ? { fileId: message.document.file_id, size: message.document.file_size ?? 0 } : 'unsupported'
}

interface CallbackContext {
  chatId: number
  data: CallbackData
  ownerId: string
}

function rejection(file: IncomingFile): string | undefined {
  if (typeof file === 'string') return file === 'none' ? texts.welcome : texts.notImage

  return file.size > MAX_IMAGE_BYTES ? texts.tooLarge : undefined
}

function startErrorText(error: StartSessionError): string {
  if (error instanceof InvalidInstructionError) return agentErrorText(error)

  return error instanceof ImageTooLargeError ? texts.tooLarge : texts.notImage
}

function instructionOf(message: TelegramMessage): string | undefined {
  const text = (message.caption ?? message.text)?.trim()

  return text === undefined || text === '' || text.startsWith('/') ? undefined : text
}

function uploadAck(initial: InitialAction): string {
  return initial.kind === 'agent' ? agentTexts.working : texts.received
}

function initialAction(message: TelegramMessage): InitialAction {
  const instruction = instructionOf(message)

  return instruction === undefined ? { kind: 'segment' } : { instruction, kind: 'agent' }
}

@Injectable()
export class TelegramUpdatesService {
  public constructor(
    private readonly commandBus: CommandBus,
    private readonly api: TelegramBotApiAdapter,
    private readonly config: TelegramConfig,
    private readonly sender: TelegramSessionSender,
    @Inject(EDITING_METRICS_PORT) private readonly metrics: EditingMetricsPort,
    @InjectPinoLogger(TelegramUpdatesService.name) private readonly logger: PinoLogger,
  ) {}

  public async handle(update: TelegramUpdate): Promise<void> {
    if (update.callback_query !== undefined) return this.onCallback(update.callback_query)
    if (update.message?.chat.type === 'private' && update.message.from !== undefined) return this.onMessage(update.message)
    this.metrics.telegramUpdate('ignored')
  }

  private async onMessage(message: TelegramMessage): Promise<void> {
    this.metrics.telegramUpdate('message')
    const file = incomingFile(message)
    const instruction = instructionOf(message)
    if (file === 'none' && instruction !== undefined) return this.instruct(message, instruction)
    await this.onUpload(message, file)
  }

  private async onUpload(message: TelegramMessage, file: IncomingFile): Promise<void> {
    const text = rejection(file)
    if (typeof file === 'string' || text !== undefined) return this.api.sendText(message.chat.id, { text: text ?? texts.notImage })
    await this.startSession(message, file.fileId)
  }

  private async startSession(message: TelegramMessage, fileId: string): Promise<void> {
    const chatId = message.chat.id
    const image = await this.api.download(fileId).catch((error: unknown) => { this.downloadFailed(error) })
    if (image === undefined) return this.api.sendText(chatId, { text: texts.downloadFailed })
    const owner = Owner.telegram(message.from?.id ?? chatId)
    const initial = initialAction(message)
    const started = await this.commandBus.execute<StartSessionCommand, Result<StartedSession, StartSessionError>>(
      new StartSessionCommand({
        idempotencyKey: `tg-msg:${String(chatId)}:${String(message.message_id)}`, image, initial, notifyRoute: this.config.notifyRoute, ownerId: owner.id,
      }),
    )
    if (started.isErr()) return this.api.sendText(chatId, { text: startErrorText(started.unwrapErr()) })
    if (started.unwrap().created) await this.api.sendText(chatId, { text: uploadAck(initial) })
  }

  private async instruct(message: TelegramMessage, text: string): Promise<void> {
    const chatId = message.chat.id
    const ownerId = Owner.telegram(message.from?.id ?? chatId).id
    const sessionId = await this.sender.latestSession(ownerId)
    if (sessionId === null) return this.api.sendText(chatId, { text: texts.welcome })
    const submitted = await this.commandBus.execute<SubmitInstructionCommand, Result<SubmitOutcome, SubmitInstructionError>>(
      new SubmitInstructionCommand({ idempotencyKey: `tg-msg:${String(chatId)}:${String(message.message_id)}`, ownerId, sessionId, text }),
    )
    if (submitted.isErr()) return this.sender.sendText(chatId, { ownerId, sessionId, text: agentErrorText(submitted.unwrapErr()) })
    await this.instructed(chatId, { outcome: submitted.unwrap(), ownerId, sessionId })
  }

  private async instructed(chatId: number, { outcome, ownerId, sessionId }: { outcome: SubmitOutcome, ownerId: string, sessionId: string }): Promise<void> {
    if (outcome.kind === 'queued') return this.queued(chatId, outcome.created)
    if (outcome.replayed) return
    if (outcome.kind === 'unlocked') return this.sender.sendText(chatId, { ownerId, sessionId, text: unlockedReply(outcome) })
    await this.undone(chatId, { ownerId, sessionId, version: outcome.version })
  }

  private async queued(chatId: number, created: boolean): Promise<void> {
    if (created) await this.api.sendText(chatId, { text: agentTexts.working })
  }

  private async undone(chatId: number, { ownerId, sessionId, version }: { ownerId: string, sessionId: string, version: number }): Promise<void> {
    const sent = await this.sender.sendSession(chatId, { caption: texts.undone, expectedVersion: version, ownerId, sessionId })
    if (!sent) await this.api.sendText(chatId, { text: agentTexts.stale })
  }

  private downloadFailed(error: unknown): void {
    this.metrics.telegramUpdate('error')
    const status = error instanceof TelegramApiError ? error.status : null
    this.logger.warn({ errorName: error instanceof Error ? error.name : typeof error, status }, 'Telegram file download failed')
  }

  private async onCallback(query: TelegramCallback): Promise<void> {
    this.metrics.telegramUpdate('callback')
    const data = decodeCallback(query.data)
    const chat = query.message?.chat
    if (data === undefined || chat?.type !== 'private') return this.api.answerCallback(query.id, texts.unknownButton)
    const context = { chatId: chat.id, data, ownerId: Owner.telegram(query.from.id).id }
    if (data.action.kind === 'undo') return this.undo(query, context)
    await this.edit(query, { ...context, edit: data.action.edit })
  }

  private async edit(query: TelegramCallback, { chatId, data, edit, ownerId }: CallbackContext & { edit: EditRequest }): Promise<void> {
    const queued = await this.commandBus.execute<RequestEditCommand, Result<QueuedJob, Error>>(new RequestEditCommand({
      edit, expectedRevision: data.revision, idempotencyKey: `tg-cb:${query.id}`, ownerId, sessionId: data.sessionId,
    }))
    if (queued.isErr()) return this.api.answerCallback(query.id, commandErrorText(queued.unwrapErr()))
    if (!queued.unwrap().created) return this.api.answerCallback(query.id)
    const text = progress[edit.operation]
    await this.api.answerCallback(query.id, text)
    await this.api.sendText(chatId, { text })
  }

  private async undo(query: TelegramCallback, { chatId, data, ownerId }: CallbackContext): Promise<void> {
    const undone = await this.commandBus.execute<UndoRevisionCommand, Result<number, Error>>(
      new UndoRevisionCommand({ expectedRevision: data.revision, ownerId, sessionId: data.sessionId }),
    )
    if (undone.isErr()) return this.api.answerCallback(query.id, commandErrorText(undone.unwrapErr()))
    await this.api.answerCallback(query.id)
    this.logger.info({ revision: undone.unwrap(), sessionId: data.sessionId }, 'Telegram undo applied')
    const sent = await this.sender.sendSession(chatId, { caption: texts.undone, ownerId, sessionId: data.sessionId })
    if (!sent) await this.api.sendText(chatId, { text: texts.unknownButton })
  }
}
