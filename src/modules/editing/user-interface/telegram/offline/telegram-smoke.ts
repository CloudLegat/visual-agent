import { createHash, randomInt, randomUUID } from 'node:crypto'

import { kindFromText, type ScriptedTurn, ScriptJudge } from '@/modules/editing/user-interface/agent/dialogue-script'

import type { OfflineBotApi, RecordedCall } from './offline-bot-api'

export interface SmokeStep {
  call: RecordedCall
  ms: number
  name: string
}

export interface SmokeResult {
  checks: Record<string, boolean>
  problems?: string[]
  run: SmokeRun
  steps: SmokeStep[]
}

export interface SmokeRun {
  chatId: number
  otherUserId: number
  runId: string
}

interface Button {
  callback_data: string
  text: string
}

export class SmokeStepError extends Error {
  public constructor(public readonly step: string, public readonly partial: SmokeStep[], options: { cause: unknown }) {
    super(`Smoke step ${step} failed`, options)
    this.name = 'SmokeStepError'
  }
}

const SMOKE_USER_ID_MIN = 1_000_000_000_000
const SMOKE_USER_ID_MAX = 2 ** 47

function buttons(call: RecordedCall): Button[] {
  const markup = call.body['reply_markup'] as { inline_keyboard?: Button[][] } | undefined

  return markup?.inline_keyboard?.flat() ?? []
}

function callbackOf(call: RecordedCall, label: string): string {
  const found = buttons(call).find(({ text }) => text.includes(label))
  if (found === undefined) throw new Error(`Button ${label} is missing in ${call.method}`)

  return found.callback_data
}

function caption(call: RecordedCall): string {
  const text = call.body['caption'] ?? call.body['text']

  return typeof text === 'string' ? text : ''
}

function isReply(call: RecordedCall): boolean {
  return (call.method === 'sendPhoto' || call.method === 'sendMessage' || call.method === 'sendDocument') && !caption(call).includes('работаю')
}

export function sha256(bytes: Buffer | undefined): string {
  return bytes === undefined ? '' : createHash('sha256').update(bytes).digest('hex')
}

export function newSmokeRun(): SmokeRun {
  const chatId = randomInt(SMOKE_USER_ID_MIN, SMOKE_USER_ID_MAX)

  return { chatId, otherUserId: chatId + 1, runId: randomUUID().slice(0, 8) }
}

export class TelegramSmoke {
  private readonly problems: string[] = []
  private readonly steps: SmokeStep[] = []
  private readonly callbackIds = new Set<string>()
  private cursor = 0
  private messageId = 0

  public constructor(
    private readonly api: OfflineBotApi,
    private readonly options: { onStep?: (step: SmokeStep) => void, run: SmokeRun, stepTimeoutMs: number },
  ) {}

  public get completed(): SmokeStep[] {
    return [...this.steps]
  }

  public async run(image: Buffer): Promise<SmokeResult> {
    await this.expect('start', { matches: (call) => caption(call).includes('Пришлите фото'), update: { message: this.message({ text: '/start' }) } })
    const fileId = `smoke-photo-${this.options.run.runId}`
    this.api.addFile(fileId, image)
    const photo = this.message({ photo: [{ file_id: fileId, file_size: image.byteLength, file_unique_id: fileId, height: 1, width: 1 }] })
    await this.expect('upload-ack', { matches: (call) => caption(call).includes('Фото получено'), update: { message: photo } })
    const selected = await this.expect('selection', { matches: (call) => call.method === 'sendPhoto' && caption(call).includes('выделен') })
    const moveId = this.callbackId()
    const moved = await this.press('move-right', { button: callbackOf(selected, '➡️'), id: moveId, matches: (call) => caption(call).includes('Объект сдвинут') })
    const replay = await this.press('replayed-callback', { button: callbackOf(selected, '➡️'), id: moveId, matches: (call) => this.answers(call, moveId) })
    const foreignId = this.callbackId()
    const foreign = await this.press('other-user-button', {
      button: callbackOf(moved, 'Удалить'), from: this.options.run.otherUserId, id: foreignId, matches: (call) => this.answers(call, foreignId),
    })
    const removed = await this.press('remove', { button: callbackOf(moved, 'Удалить'), matches: (call) => caption(call).includes('удалён') })
    const staleId = this.callbackId()
    const stale = await this.press('stale-button', { button: callbackOf(selected, 'Удалить'), id: staleId, matches: (call) => this.answers(call, staleId) })
    const undoMove = await this.press('undo-remove', { button: callbackOf(removed, 'Отменить'), matches: (call) => caption(call).includes('Вернул') })
    const undoOriginal = await this.press('undo-move', { button: callbackOf(undoMove, 'Отменить'), matches: (call) => caption(call).includes('Вернул') })

    return {
      checks: {
        crossUserButtonRejected: caption(foreign).includes('Не нашёл'),
        duplicateCallbackAnsweredSilently: replay.body['text'] === undefined,
        duplicateCallbackDidNotRequeue: this.count((call) => caption(call).includes('Объект сдвинут')) === 1,
        staleButtonRejected: caption(stale).includes('старой версии'),
        undoRestoresMove: sha256(undoMove.file) === sha256(moved.file),
        undoRestoresOriginalSelection: sha256(undoOriginal.file) === sha256(selected.file),
        undoToOriginalHasNoUndo: !buttons(undoOriginal).some(({ text }) => text.includes('Отменить')),
      },
      run: this.options.run,
      steps: this.completed,
    }
  }

  public async dialogue(image: Buffer, script: readonly ScriptedTurn[]): Promise<SmokeResult> {
    const [first] = script
    if (first === undefined) throw new Error('The dialogue script is empty')
    const fileId = `smoke-dialogue-${this.options.run.runId}`
    this.api.addFile(fileId, image)
    const photo = this.message({ caption: first.text, photo: [{ file_id: fileId, file_size: image.byteLength, file_unique_id: fileId, height: 1, width: 1 }] })
    await this.expect('upload-ack', { matches: (call) => caption(call).includes('работаю'), update: { message: photo } })
    const judge = new ScriptJudge(image)
    const checks: Record<string, boolean> = {}
    for (const [index, turn] of script.entries()) {
      const name = `turn-${String(index + 1).padStart(2, '0')}-${turn.expect}`
      const problems = await this.scriptedTurn({ first: index === 0, judge, name, turn })
      checks[name] = problems.length === 0
      this.problems.push(...problems.map((problem) => `${name} «${turn.text}»: ${problem}`))
    }


    return { checks, problems: this.problems, run: this.options.run, steps: this.completed }
  }

  private async scriptedTurn({ first, judge, name, turn }: { first: boolean, judge: ScriptJudge, name: string, turn: ScriptedTurn }): Promise<string[]> {
    const update = first ? {} : { update: { message: this.message({ text: turn.text }) } }
    const reply = await this.expect(name, { matches: isReply, ...update })
    const image = reply.method === 'sendPhoto' ? reply.file ?? null : null

    return judge.judge(turn, { image, kind: kindFromText(caption(reply)), locks: null, text: caption(reply) })
  }

  private answers(call: RecordedCall, callbackId: string): boolean {
    return call.method === 'answerCallbackQuery' && call.body['callback_query_id'] === callbackId
  }

  private belongsToRun(call: RecordedCall): boolean {
    const chatId = call.body['chat_id']
    const callbackId = call.body['callback_query_id']
    if (typeof callbackId === 'string') return this.callbackIds.has(callbackId)

    return (typeof chatId === 'string' || typeof chatId === 'number') && String(chatId) === String(this.options.run.chatId)
  }

  private callbackId(): string {
    return `smoke-${this.options.run.runId}-${String(this.callbackIds.size + 1)}`
  }

  private count(predicate: (call: RecordedCall) => boolean): number {
    return this.api.calls.filter((call) => this.belongsToRun(call) && predicate(call)).length
  }

  private message(content: Record<string, unknown>): Record<string, unknown> {
    const user = { first_name: 'Smoke', id: this.options.run.chatId, is_bot: false }
    this.messageId += 1

    return { chat: { id: user.id, type: 'private' }, date: Math.floor(Date.now() / 1000), from: user, message_id: this.messageId, ...content }
  }

  private async press(name: string, request: { button: string, from?: number, id?: string, matches: (call: RecordedCall) => boolean }): Promise<RecordedCall> {
    const id = request.id ?? this.callbackId()
    this.callbackIds.add(id)
    const userId = request.from ?? this.options.run.chatId
    const callback = {
      chat_instance: this.options.run.runId,
      data: request.button,
      from: { first_name: 'Smoke', id: userId, is_bot: false },
      id,
      message: { chat: { id: userId, type: 'private' }, date: 0, message_id: 1 },
    }

    return this.expect(name, { matches: request.matches, update: { callback_query: callback } })
  }

  private async expect(name: string, request: { matches: (call: RecordedCall) => boolean, update?: Record<string, unknown> }): Promise<RecordedCall> {
    const started = Date.now()
    if (request.update !== undefined) this.api.pushUpdate(request.update)
    const matches = (call: RecordedCall): boolean => this.belongsToRun(call) && request.matches(call)
    const call = await this.api.waitForCall(matches, { after: this.cursor, timeoutMs: this.options.stepTimeoutMs }).catch((error: unknown) => {
      throw new SmokeStepError(name, this.completed, { cause: error })
    })
    this.cursor = this.api.calls.indexOf(call) + 1
    const step = { call, ms: Date.now() - started, name }
    this.steps.push(step)
    this.options.onStep?.(step)

    return call
  }
}
