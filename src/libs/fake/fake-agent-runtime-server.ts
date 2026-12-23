import { createServer, type Server, type ServerResponse } from 'node:http'
import { setTimeout } from 'node:timers/promises'

import type { Raster } from '@/modules/editing/domain/agent/raster'

import { ImageCodecAdapter } from '@/modules/editing/infrastructure/agent/image-codec.adapter'

interface WireStep {
  box?: [number, number, number, number]
  dx?: number
  prompt?: string
  target?: string
  tool: string
}

interface Reply {
  body: object
  headers?: Record<string, string>
  status: number
}

interface PlanRule {
  pattern: RegExp
  plan: (match: RegExpExecArray) => object
}

const BOX: [number, number, number, number] = [300, 300, 600, 600]
const STEP_KEYS = new Set(['box', 'dx', 'dy', 'prompt', 'target', 'tool'])
const codec = new ImageCodecAdapter()

const planRules: PlanRule[] = [
  { pattern: /^что .*\?$/, plan: () => ({ answer: 'На фото кот на светлом фоне.', steps: [] }) },
  { pattern: /хитрый план/, plan: () => ({ steps: [{ target: 'кот', tool: 'unlock' }] }) },
  { pattern: /тайком/, plan: () => ({ steps: [{ box: BOX, prompt: 'a dragon', target: 'кот', tool: 'replace' }] }) },
  { pattern: /нарисуй (.+)$/, plan: (match) => ({ steps: [{ prompt: match[1], tool: 'generate' }] }) },
  { pattern: /(?:закрепи|не трогай) (\S+)/, plan: (match) => ({ steps: [{ box: BOX, target: match[1], tool: 'lock' }] }) },
  { pattern: /(?:убери|удали) (\S+)/, plan: (match) => ({ steps: [{ box: BOX, target: match[1], tool: 'remove' }] }) },
  { pattern: /сдвинь (\S+) вправо/, plan: (match) => ({ steps: [{ box: BOX, dx: 40, dy: 0, target: match[1], tool: 'move' }] }) },
  { pattern: /замени (\S+) на (.+)$/, plan: (match) => ({ steps: [{ box: BOX, prompt: match[2], target: match[1], tool: 'replace' }] }) },
]

function pixelBox(box: [number, number, number, number], raster: Raster): { x1: number, x2: number, y1: number, y2: number } {
  return { x1: Math.round(box[0] * raster.width / 1000), x2: Math.round(box[2] * raster.width / 1000), y1: Math.round(box[1] * raster.height / 1000), y2: Math.round(box[3] * raster.height / 1000) }
}

function paint(raster: Raster, { area, locked, rgb }: { area: (col: number, row: number) => boolean, locked: Raster | null, rgb: [number, number, number] }): { image: Raster, mask: Raster } {
  const image = { ...raster, data: new Uint8Array(raster.data) }
  const mask = { ...raster, data: new Uint8Array(raster.data.length).fill(0) }
  for (let pixel = 0; pixel < raster.width * raster.height; pixel++) {
    const free = (locked?.data[pixel * 4] ?? 0) < 128
    if (!free || !area(pixel % raster.width, (pixel / raster.width) | 0)) continue
    image.data.set(rgb, pixel * 4)
    mask.data.set([255, 255, 255], pixel * 4)
  }

  mask.data.forEach((_value, index) => { if (index % 4 === 3) mask.data[index] = 255 })

  return { image, mask }
}

function encode(raster: Raster, gray = false): string {
  return codec.encodePng(raster, { gray }).toString('base64')
}

function renderProblem({ image, locked, step }: { image: Raster | null, locked: Raster | null, step: WireStep }): string | null {
  if (image === null) return 'Expected an opaque single-frame image at most 1024 px per edge'
  if (Object.keys(step).some((key) => !STEP_KEYS.has(key))) return 'Invalid request fields'

  return locked !== null && (locked.width !== image.width || locked.height !== image.height) ? 'Locked mask must match the source image dimensions' : null
}

function untouched(image: Raster, inBox: (col: number, row: number) => boolean): object {
  return { image_base64: encode(image), mask_base64: encode(paint(image, { area: inBox, locked: null, rgb: [0, 0, 0] }).mask, true), verified: true }
}

function specialEdit(step: WireStep, { image, inBox }: { image: Raster, inBox: (col: number, row: number) => boolean }): object | null {
  const everywhere = (): boolean => true
  const target = step.target ?? ''
  const blank = { data: new Uint8Array(512 * 512 * 4).fill(255), height: 512, width: 512 }
  const edits: [boolean, () => object][] = [
    [step.tool === 'generate', () => ({ image_base64: encode(paint(blank, { area: everywhere, locked: null, rgb: [20, 40, 160] }).image), verified: true })],
    [target.startsWith('призрак') || step.tool === 'lock' || step.tool === 'inspect', () => untouched(image, inBox)],
    [target.startsWith('вандал'), () => ({ image_base64: encode(paint(image, { area: everywhere, locked: null, rgb: [255, 0, 255] }).image), verified: true })],
  ]

  return edits.find(([applies]) => applies)?.[1]() ?? null
}

function invalid(detail: string): Reply {
  return { body: { detail }, status: 422 }
}

export class FakeAgentRuntimeServer {
  public readonly plans: { context?: string, image?: { height: number, width: number }, text: string }[] = []
  public readonly renders: { image: { height: number, width: number }, locked: boolean, step: WireStep }[] = []
  public busy = 0
  public renderDelayMs = 0
  private server: Server | undefined

  public get url(): string {
    const address = this.server?.address()
    if (typeof address !== 'object' || address === null) throw new Error('Fake agent runtime is not listening')

    return `http://127.0.0.1:${String(address.port)}`
  }

  public async close(): Promise<void> {
    const server = this.server
    if (server !== undefined) await new Promise<void>((resolve) => server.close(() => { resolve() }))
  }

  public async start(): Promise<void> {
    this.server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        void this.route(request.url ?? '', JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>).then((reply) => { send(response, reply) })
      })
    })
    const server = this.server
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  }

  private async route(path: string, body: Record<string, unknown>): Promise<Reply> {
    if (this.busy > 0) {
      this.busy -= 1

      return { body: { detail: 'Inference is busy' }, headers: { 'retry-after': '0' }, status: 503 }
    }

    return path === '/v1/plan' ? this.plan(body) : this.render(body)
  }

  private plan(body: Record<string, unknown>): Reply {
    const text = String(body['text']).toLowerCase()
    const image = this.decode(body['image_base64'])
    this.plans.push({ text, ...typeof body['context'] === 'string' ? { context: body['context'] } : {}, ...image === null ? {} : { image: { height: image.height, width: image.width } } })
    const lastLine = text.split('\n').at(-1) ?? ''
    const matched = planRules.map((rule) => ({ match: rule.pattern.exec(lastLine), rule })).find(({ match }) => match !== null)
    const plan = matched?.match == null ? { clarification: 'Что именно сделать?', steps: [] } : matched.rule.plan(matched.match)

    return { body: plan, status: 200 }
  }

  private async render(body: Record<string, unknown>): Promise<Reply> {
    await setTimeout(this.renderDelayMs)
    const step = body['step'] as WireStep
    const image = this.decode(body['image_base64'])
    const locked = body['locked_mask_base64'] === undefined ? null : this.decode(body['locked_mask_base64'])
    const problem = renderProblem({ image, locked, step })
    if (problem !== null || image === null) return invalid(problem ?? 'Expected an image')
    this.renders.push({ image: { height: image.height, width: image.width }, locked: locked !== null, step })

    return { body: this.edit(step, { image, locked }), status: 200 }
  }

  private edit(step: WireStep, { image, locked }: { image: Raster, locked: Raster | null }): object {
    const rect = pixelBox(step.box ?? BOX, image)
    const inBox = (col: number, row: number): boolean => col >= rect.x1 && col < rect.x2 && row >= rect.y1 && row < rect.y2
    const special = specialEdit(step, { image, inBox })
    if (special !== null) return special
    const painted = paint(image, { area: inBox, locked, rgb: step.tool === 'replace' ? [30, 200, 60] : [128, 128, 128] })

    return { image_base64: encode(painted.image), mask_base64: encode(painted.mask, true), verified: true }
  }

  private decode(value: unknown): Raster | null {
    if (typeof value !== 'string') return null
    const decoded = codec.decode(Buffer.from(value, 'base64'))
    if (decoded.isErr()) return null
    const raster = decoded.unwrap()
    const opaque = raster.data.every((value, index) => index % 4 !== 3 || value === 255)

    return Math.max(raster.width, raster.height) <= 1024 && opaque ? raster : null
  }
}

function send(response: ServerResponse, reply: Reply): void {
  response.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers }).end(JSON.stringify(reply.body))
}
