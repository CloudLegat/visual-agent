import type { CommandBus, QueryBus } from '@nestjs/cqrs'

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'

import { AgentDialogue, type DialogueReply } from '@/modules/editing/user-interface/agent/agent-dialogue'

export interface AgentChatOptions {
  image?: string | undefined
  input: NodeJS.ReadableStream
  instruction?: string | undefined
  output: NodeJS.WritableStream
  out: string
  ownerId: string
  session?: string | undefined
  timeoutMs: number
}

interface ChatTurn {
  ms: number
  file: string | null
  kind: string
  say: string
  text: string
}

const HELP = 'Пишите, что изменить на картинке. Команды: /show — текущая картинка, /undo — отмена, /quit — выход.'

export class AgentChat {
  private readonly dialogue: AgentDialogue
  private readonly turns: ChatTurn[] = []
  private started = 0
  private sessionId = ''

  public constructor(buses: { commandBus: CommandBus, queryBus: QueryBus }, private readonly options: AgentChatOptions) {
    this.dialogue = new AgentDialogue(buses, { ownerId: options.ownerId, timeoutMs: options.timeoutMs })
  }

  public async run(): Promise<{ out: string, sessionId: string, turns: number }> {
    await mkdir(this.options.out, { recursive: true })
    this.started = Date.now()
    await this.begin()
    this.print(HELP)
    const lines = createInterface({ input: this.options.input, output: this.options.output, terminal: false })
    for await (const line of lines) {
      if (!await this.handle(line.trim())) break
    }

    lines.close()
    await writeFile(path.join(this.options.out, 'transcript.json'), JSON.stringify({ ownerId: this.options.ownerId, sessionId: this.sessionId, turns: this.turns }, null, 2))

    return { out: this.options.out, sessionId: this.sessionId, turns: this.turns.length }
  }

  private async begin(): Promise<void> {
    if (this.options.session !== undefined) {
      this.sessionId = this.options.session
      await this.show('/show', await this.dialogue.current(this.sessionId))

      return
    }

    const image = await readFile(this.options.image ?? '')
    const opened = (await this.dialogue.open({ idempotencyKey: `cli:${randomUUID()}`, image, instruction: this.options.instruction })).unwrap()
    this.sessionId = opened.sessionId
    this.print(`Сессия ${this.sessionId}`)
    await this.show(this.options.instruction ?? '/open', opened.reply ?? await this.dialogue.current(this.sessionId))
  }

  private async handle(line: string): Promise<boolean> {
    if (line === '') return true
    if (line === '/quit') return false
    this.started = Date.now()
    const reply = await this.reply(line)
    await this.show(line, reply)

    return true
  }

  private async reply(line: string): Promise<DialogueReply | null> {
    if (line === '/show') return this.dialogue.current(this.sessionId)
    if (line === '/undo') return this.dialogue.undo(this.sessionId)
    this.print('…')

    return this.dialogue.say({ idempotencyKey: `cli:${randomUUID()}`, sessionId: this.sessionId, text: line.replaceAll('\\n', '\n') })
  }

  private async show(say: string, reply: DialogueReply | null): Promise<void> {
    if (reply === null) {
      this.print('Не нашёл эту сессию.')

      return
    }

    const ms = Date.now() - this.started
    const file = reply.image === null ? null : await this.save(reply.image)
    this.turns.push({ file, kind: reply.kind, ms, say, text: reply.text })
    this.print(`Бот: ${reply.text}${file === null ? '' : `\n     картинка: ${path.join(this.options.out, file)}`}`)
  }

  private async save(image: NonNullable<DialogueReply['image']>): Promise<string> {
    const file = `${String(this.turns.length + 1).padStart(2, '0')}-rev${String(image.revision)}.${image.mime.split('/')[1] ?? 'png'}`
    await writeFile(path.join(this.options.out, file), image.bytes)

    return file
  }

  private print(text: string): void {
    this.options.output.write(`${text}\n`)
  }
}
