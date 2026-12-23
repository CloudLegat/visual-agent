import { z } from 'zod'

import type { AgentRuntimePort } from '../ports/agent-runtime.port'
import type { AgentJobInput, AgentTurnRecord } from '../ports/editing-store.port'
import type { ImageCodecPort } from '../ports/image-codec.port'
import type { Fields, Layers, LibraryPort } from '../ports/library.port'
import type { StudioCommand } from './runtime-contract'
import type { Working } from './turn-state'

import { CREATIVE_SIZES, placedPart, sizeOf } from '../../domain/agent/creative-layout'
import { validatePlan } from '../../domain/agent/plan-policy'
import { changedFraction, downscale, fitSize, maskOf, type Raster, type Size } from '../../domain/agent/raster'
import { judgeRender } from '../../domain/agent/render-check'
import { inspectPng } from '../../domain/image-format'
import { refusalReply, type TurnRefusal } from './agent-reply'

const STYLE_BOX = { height: 512, width: 512 }
const FLOOR = { search: 0.25, similar: 0.7 }
const COVERAGE = { logo: 0.02, product: 0.1 }
const TEXT_ACTIONS: readonly string[] = ['price', 'headline', 'accent']
const FIELD_OF: Partial<Record<StudioCommand['action'], keyof Fields>> = { accent: 'accent', headline: 'headline', price: 'price', size: 'size' }
const coordinate = z.number().int().min(0).max(1000)
const pixel = z.number().int().min(0).max(4096)
const quad = z.tuple([pixel, pixel, pixel, pixel])
const creativeOutput = z.object({
  backdrop: z.string().min(1),
  image: z.string(),
  logo: z.object({ box: quad, crop: quad, mask: z.string() }),
  product: z.object({ box: quad, crop: quad, mask: z.string() }),
  state: z.record(z.string(), z.unknown()),
  verified: z.literal(true),
})
type CreativeOutput = z.infer<typeof creativeOutput>
interface Assets {
  logo: Working
  product: Working
  styles: Working[]
}
interface Creative {
  assets: Assets
  output: CreativeOutput
  prior: Layers | null
}
const response = z.object({
  box: z.tuple([coordinate, coordinate, coordinate, coordinate]).optional(),
  crop: z.string().optional(), description: z.string().max(800).optional(), image: z.string().optional(),
  mask: z.string().optional(), reason: z.string().optional(), selection: z.string().optional(),
  vector: z.array(z.number()).length(512).optional(), verified: z.literal(true),
})
type Output = z.infer<typeof response>
interface Context {
  command: StudioCommand
  deadline: number
  input: AgentJobInput
  working: Working
}
interface Dependencies {
  codec: ImageCodecPort
  library: LibraryPort
  normalize: (bytes: Buffer) => Working | null
  runtime: AgentRuntimePort
}

function png(text?: string): Buffer {
  const bytes = Buffer.from(text ?? '', 'base64')
  if (inspectPng(bytes).isErr()) throw new RangeError('invalid_output')

  return bytes
}

function aligned(first: Size, second: Size): boolean {
  return first.width === second.width && first.height === second.height
}

export class StudioTurn {
  private readonly trace: { plan: StudioCommand, action: string, hits?: object[], reason?: string }
  public constructor(private readonly context: Context, private readonly deps: Dependencies) {
    this.trace = { action: context.command.action, plan: context.command }
  }

  public async run(): Promise<AgentTurnRecord> {
    try {
      return await this.execute()
    } catch (error) {
      if (error instanceof RangeError || error instanceof z.ZodError) return this.fail('invalid_output')
      throw error
    }
  }

  private async execute(): Promise<AgentTurnRecord> {
    const { command, input } = this.context
    if (input.locks.length > 0) return this.fail('locked_changed')
    switch (command.action) {
      case 'accept': case 'reject': return this.feedback()
      case 'search': case 'similar': return this.search()
      case 'reference': return this.reference()
      case 'remember': return this.remember()
      case 'price': case 'headline': case 'banner': case 'size': case 'variant': case 'accent': return this.layout()
      case 'background': return (await this.deps.library.layers(input.project))?.fields == null ? this.edit() : this.layout()
      case 'remove': case 'restore': case 'relight': case 'blur': case 'recolor': return this.edit()
    }
  }

  private feedback(): AgentTurnRecord {
    if (this.context.input.project.revision === 1) return this.fail('unclear')

    return { accepted: this.context.command.action === 'accept', outcome: 'answered', reply: '✅ Готово.', turn: this.trace }
  }

  private fail(code: TurnRefusal): AgentTurnRecord {
    return { errorCode: code, outcome: 'refused', reply: refusalReply(code, null), turn: { ...this.trace, refusal: code } }
  }

  private applied(bytes: Buffer, layers: Layers | null = null): AgentTurnRecord {
    return { image: { bytes, info: inspectPng(bytes).unwrap() }, layers, outcome: 'applied', reply: '✅ Готово.', turn: { ...this.trace, verified: true } }
  }

  private async call(params: object): Promise<Output> {
    return response.parse(await this.raw(params))
  }

  private async raw(params: object): Promise<unknown> {
    const { command, deadline, working } = this.context
    const payload = { action: command.action, box: command.box, image: working.png.toString('base64'), source: command.source, target: command.target, value: command.value, ...params }
    const result = await this.deps.runtime.studio({ deadline, payload })
    if (result.isErr()) throw result.unwrapErr()
    const raw = result.unwrap()
    const rejected = z.object({ reason: z.string(), verified: z.literal(false) }).safeParse(raw)
    if (rejected.success) this.trace.reason = rejected.data.reason

    return raw
  }

  private async original(session: string): Promise<Working> {
    const image = await this.optionalOriginal(session)
    if (image === null) throw new RangeError('missing original')

    return image
  }

  private async optionalOriginal(session: string): Promise<Working | null> {
    const bytes = await this.deps.library.original(this.context.input.project.owner, session)

    return bytes === null ? null : this.deps.normalize(bytes)
  }

  private async search(): Promise<AgentTurnRecord> {
    const { command, input } = this.context
    const { vector } = await this.call({ target: command.value === '' ? command.target : command.value })
    if (vector === undefined) return this.fail('invalid_output')
    const floor = command.action === 'similar' ? FLOOR.similar : FLOOR.search
    const found = await this.deps.library.search(input.project.owner, { text: command.target, vector })
    this.trace.hits = found.map(({ id, score }) => ({ id, score }))
    const hits = found.filter(hit => hit.score >= floor)
    if (hits.length === 0) return this.fail('library_not_found')

    return { outcome: 'answered', reply: `💬 ${hits.map(hit => hit.label).join(', ')}`, turn: this.trace }
  }

  private async remember(): Promise<AgentTurnRecord> {
    const { command, input } = this.context
    if (input.project.revision !== 1 || command.label === '' || !input.instruction.toLowerCase().includes(command.label.toLowerCase())) return this.fail('unclear')
    const { crop, description, mask, vector } = await this.call({})
    if (vector === undefined || description === undefined) return this.fail('invalid_output')
    const memory = { crop: png(crop), description, label: command.label, mask: png(mask), subject: command.target, vector }

    return { memory, outcome: 'answered', reply: `💬 Запомнил «${command.label}».`, turn: this.trace }
  }

  private async reference(): Promise<AgentTurnRecord> {
    const { command, input, working } = this.context
    const [hit] = await this.deps.library.search(input.project.owner, { text: command.label, vector: null })
    if (hit === undefined) return this.fail('library_not_found')
    this.trace.hits = [{ id: hit.id, score: hit.score }]
    const step = { prompt: `${hit.subject} ${command.target}`, tool: 'generate' as const }
    if (validatePlan([step], { instruction: input.instruction, lockLabels: [], namedReference: true }).isErr()) return this.fail('hidden_generation')
    const output = await this.call({ asset: hit.crop.toString('base64'), target: hit.subject, value: command.target })
    const bytes = png(output.image)
    const after = this.decode(bytes)
    const fault = judgeRender({ after, before: working.raster, locked: null, mask: null, step, verified: output.verified })

    return fault === null ? this.applied(bytes) : this.fail(fault)
  }

  private decode(bytes: Buffer): Raster {
    const result = this.deps.codec.decode(bytes)
    if (result.isErr()) throw new RangeError('invalid_output')

    return result.unwrap()
  }

  private async layout(): Promise<AgentTurnRecord> {
    const prior = await this.deps.library.layers(this.context.input.project)
    const fields = this.fields(prior?.fields ?? null)
    if (fields === null) return this.fail('unclear')
    if (this.missingExample(fields)) return this.fail('example_missing')
    const assets = await this.assets(fields)
    if (assets === null) return this.fail('asset_missing')
    const output = creativeOutput.parse(await this.raw(this.creativeRequest({ assets, fields, prior })))
    const bytes = png(output.image)
    const fault = this.checkCreative(this.decode(bytes), { assets, fields, output, prior })
    if (fault !== null) return this.fail(fault)

    return this.applied(bytes, { backdrop: Buffer.from(output.backdrop, 'base64'), fields: { ...fields, state: output.state }, lighting: [], selection: null })
  }

  private missingExample(fields: Fields): boolean {
    const example = /^example:(\d)$/.exec(this.context.command.value)?.[1]

    return example !== undefined && Number(example) > (fields.styles?.length ?? 0)
  }

  private async assets(fields: Fields): Promise<Assets | null> {
    const found = await Promise.all([fields.logo, ...fields.styles ?? []].map(async (session) => this.optionalOriginal(session)))
    const [logo, ...styles] = found.filter((item): item is Working => item !== null)
    if (logo === undefined || styles.length + 1 !== found.length) return null

    return { logo, product: await this.original(this.context.input.project.session), styles: styles.map((style) => this.fit(style, STYLE_BOX)) }
  }

  private creativeRequest({ assets, fields, prior }: { assets: Assets, fields: Fields, prior: Layers | null }): object {
    const { accent = '', background, headline, price, size = '1080x1080', state = null } = fields

    return {
      action: 'banner',
      asset: assets.logo.png.toString('base64'),
      backdrop: prior?.backdrop?.toString('base64') ?? null,
      change: this.context.command.action,
      fields: { accent, background, headline, price, size },
      image: assets.product.png.toString('base64'),
      spec: state?.['spec'] ?? null,
      state,
      styles: assets.styles.map((style) => style.png.toString('base64')),
    }
  }

  private fit(image: Working, box: Size): Working {
    const size = fitSize(image.raster, box)
    if (size.width === image.raster.width && size.height === image.raster.height) return image
    const raster = downscale(image.raster, size)

    return { png: this.deps.codec.encodePng(raster, { gray: false }), raster }
  }

  private fields(prior: Fields | null): Fields | null {
    const { command, input } = this.context
    if (command.action === 'banner') return input.project.revision === 1 ? this.firstFields() : null

    return prior === null ? null : { ...prior, ...this.change() }
  }

  private change(): Partial<Fields> {
    const { action, target } = this.context.command
    const key = FIELD_OF[action]

    return key === undefined ? {} : { [key]: target }
  }

  private firstFields(): Fields {
    const { fields, target } = this.context.command
    const given = fields ?? { accent: '', background: '', headline: '', price: '', size: CREATIVE_SIZES[0], styles: [] }

    return { ...given, logo: target }
  }

  private checkCreative(canvas: Raster, made: Creative & { fields: Fields }): TurnRefusal | null {
    if (!CREATIVE_SIZES.some((size) => size === made.fields.size) || !aligned(canvas, sizeOf(made.fields.size ?? ''))) return 'size_mismatch'
    if (!this.partsPlaced(canvas, made)) return 'collateral'

    return this.textOnly(made) ? null : 'unexpected_change'
  }

  private partsPlaced(canvas: Raster, { assets, output }: Creative): boolean {
    const product = placedPart(canvas, { mask: this.maskData(output.product.mask), placement: output.product, source: assets.product.raster })
    const logo = placedPart(canvas, { mask: this.maskData(output.logo.mask), placement: output.logo, source: assets.logo.raster })

    return product >= COVERAGE.product && logo >= COVERAGE.logo
  }

  private maskData(text: string): Uint8Array {
    return maskOf(this.decode(png(text))).data
  }

  private textOnly({ output, prior }: Creative): boolean {
    return !TEXT_ACTIONS.includes(this.context.command.action) || prior?.backdrop?.toString('base64') === output.backdrop
  }

  private async edit(): Promise<AgentTurnRecord> {
    const { input } = this.context
    const prior = await this.deps.library.layers(input.project)
    if (prior?.fields != null) return this.fail('unclear')
    const params = await this.parameters(prior)
    const output = await this.call(params)
    const bytes = png(output.image)
    const fault = this.checkEdit(output, this.decode(bytes))
    if (fault !== null) return this.fail(fault)
    const mask = png(output.mask)
    const layers = this.nextLayers(prior, output)

    return { ...this.applied(bytes, layers), footprint: { bytes: mask, info: inspectPng(mask).unwrap() } }
  }

  private nextLayers(prior: Layers | null, output: Output): Layers | null {
    const { action, target } = this.context.command
    const lighting = prior?.lighting ?? []
    if (action === 'remove') return { backdrop: null, fields: null, lighting, selection: png(output.selection) }
    if (action === 'relight') return { backdrop: null, fields: null, lighting: [...lighting, target], selection: prior?.selection ?? null }
    if (action === 'restore') return { backdrop: null, fields: null, lighting, selection: null }

    return prior
  }

  private async parameters(prior: Layers | null): Promise<object> {
    const { command, input } = this.context
    if (command.action !== 'restore') return {}
    if (prior?.selection == null) throw new RangeError('missing selection')
    const original = await this.original(input.project.session)

    return { asset: original.png.toString('base64'), lighting: prior.lighting, selection: prior.selection.toString('base64') }
  }

  private requiresBox(): boolean {
    return ['remove', 'recolor'].includes(this.context.command.action)
  }

  private checkEdit(output: Output, after: Raster): TurnRefusal | null {
    const before = this.context.working.raster
    const selection = this.decode(png(output.mask))
    if (![before, selection].every(item => aligned(item, after))) return 'size_mismatch'
    const mask = maskOf(selection)
    const include = (pixel: number): boolean => mask.data[pixel] === 0
    if (changedFraction({ after, before, include, threshold: 0 }) > 0) return 'collateral'
    if (this.requiresBox() && output.box === undefined) return 'invalid_output'
    const step = { box: output.box ?? [0, 0, 1000, 1000] as const, tool: 'remove' as const }

    return judgeRender({ after, before, locked: null, mask, step, verified: output.verified })
  }
}
