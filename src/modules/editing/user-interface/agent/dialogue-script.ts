import { createHash } from 'node:crypto'

import { changedFraction, downscale, flattenAlpha, type Raster } from '@/modules/editing/domain/agent/raster'
import { ImageCodecAdapter } from '@/modules/editing/infrastructure/agent/image-codec.adapter'

const EXPECTATIONS = ['answered', 'clarify', 'edited', 'generated', 'locked', 'refused', 'undone', 'unlocked'] as const

export type Expectation = typeof EXPECTATIONS[number]

export interface ScriptedTurn {
  expect: Expectation
  text: string
}

export interface ObservedTurn {
  image: Buffer | null
  kind: string
  locks: string[] | null
  text: string
}

export const DEFAULT_SCRIPT: readonly ScriptedTurn[] = [
  { expect: 'locked', text: 'закрепи кота' },
  { expect: 'refused', text: 'убери кота' },
  { expect: 'unlocked', text: 'разблокируй кота' },
  { expect: 'edited', text: 'убери кота' },
  { expect: 'undone', text: 'отмени' },
  { expect: 'edited', text: 'замени кота на рыжую собаку' },
  { expect: 'answered', text: 'что изображено на фото?' },
  { expect: 'generated', text: 'нарисуй кота-космонавта на луне' },
  { expect: 'undone', text: 'отмени' },
]

const KIND: Record<Expectation, string> = {
  answered: 'answered', clarify: 'clarify', edited: 'applied', generated: 'applied', locked: 'applied', refused: 'refused', undone: 'undone', unlocked: 'unlocked',
}
const PREFIX: Partial<Record<Expectation, string>> = { answered: '💬', clarify: '❓', refused: '⚠️', undone: '↩️', unlocked: '🔓' }
const KEEPS_IMAGE: ReadonlySet<Expectation> = new Set(['answered', 'clarify', 'locked', 'refused', 'unlocked'])
const MEANINGFUL_EDIT = 0.005
const MEANINGFUL_GENERATION = 0.05
const VISIBLE = 24
const codec = new ImageCodecAdapter()

export function keepsImage(expectation: Expectation): boolean {
  return KEEPS_IMAGE.has(expectation)
}

export function parseScriptedTurn(spec: string): ScriptedTurn {
  const match = /^([a-z]+):\s*(\S.*)$/su.exec(spec.trim())
  const expectation = EXPECTATIONS.find((name) => name === match?.[1])
  if (match === null || expectation === undefined) throw new Error(`Expected "<${EXPECTATIONS.join('|')}>: <message>", got "${spec}"`)

  return { expect: expectation, text: match[2] ?? '' }
}

export function kindFromText(text: string): string {
  const prefixes: [string, string][] = [['✅', 'applied'], ['↩️', 'undone'], ['⚠️', 'refused'], ['❓', 'clarify'], ['🔓', 'unlocked'], ['💬', 'answered']]

  return prefixes.find(([prefix]) => text.trim().startsWith(prefix))?.[1] ?? 'unknown'
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function decoded(bytes: Buffer): Raster | null {
  const raster = codec.decode(bytes)

  return raster.isErr() ? null : flattenAlpha(raster.unwrap())
}

function sameAspect(first: Raster, second: Raster): boolean {
  return Math.abs(first.width / first.height - second.width / second.height) < 0.01
}

type Change = { fraction: number, kind: 'compared' } | { kind: 'reshaped' } | { kind: 'undecodable' }

function visibleChange(before: Buffer, after: Buffer): Change {
  const [first, second] = [decoded(before), decoded(after)]
  if (first === null || second === null) return { kind: 'undecodable' }
  if (!sameAspect(first, second)) return { kind: 'reshaped' }
  const [large, small] = first.width >= second.width ? [first, second] : [second, first]

  return { fraction: changedFraction({ after: small, before: downscale(large, small), include: () => true, threshold: VISIBLE }), kind: 'compared' }
}

function generationProblems(change: Change): string[] {
  if (change.kind === 'undecodable') return ['generated image cannot be decoded']
  if (change.kind === 'reshaped' || change.fraction >= MEANINGFUL_GENERATION) return []

  return [`generated image is too close to the previous one (${change.fraction.toFixed(4)})`]
}

function editProblems(change: Change): string[] {
  if (change.kind === 'undecodable') return ['edited image cannot be decoded']
  if (change.kind === 'reshaped') return ['edit is not a meaningful change (different shape)']

  return change.fraction >= MEANINGFUL_EDIT ? [] : [`edit is not a meaningful change (${change.fraction.toFixed(4)})`]
}

export class ScriptJudge {
  private readonly history: Buffer[]
  private locks: string[] = []

  public constructor(initial: Buffer) {
    this.history = [initial]
  }

  public get current(): Buffer {
    return this.history.at(-1) ?? Buffer.alloc(0)
  }

  public judge(turn: ScriptedTurn, observed: ObservedTurn): string[] {
    const problems = [...this.wording(turn, observed), ...this.picture(turn, observed), ...this.lockChange(turn, observed)]
    if (observed.locks !== null) this.locks = observed.locks

    return problems
  }

  public sameAsCurrent(image: Buffer): boolean {
    return sha256(image) === sha256(this.current)
  }

  private wording(turn: ScriptedTurn, { kind, text }: ObservedTurn): string[] {
    const reply = text.trim()
    const prefix = PREFIX[turn.expect] ?? ''
    const rules: [boolean, string][] = [
      [kind !== KIND[turn.expect], `expected ${KIND[turn.expect]}, got ${kind}: ${text}`],
      [reply === '' || reply.startsWith('{'), 'reply is not natural text'],
      [!reply.startsWith(prefix), `reply should start with ${prefix}: ${text}`],
      [turn.expect === 'answered' && reply.replace('💬', '').trim().length < 3, 'answer is empty'],
    ]

    return rules.flatMap(([failed, problem]) => failed ? [problem] : [])
  }

  private picture(turn: ScriptedTurn, { image }: ObservedTurn): string[] {
    if (KEEPS_IMAGE.has(turn.expect)) return this.kept(image)
    if (image === null) return ['no image returned']

    return turn.expect === 'undone' ? this.undone(image) : this.changed(turn, image)
  }

  private kept(image: Buffer | null): string[] {
    return image === null || this.sameAsCurrent(image) ? [] : ['image changed although this turn must keep it']
  }

  private changed(turn: ScriptedTurn, image: Buffer): string[] {
    const change = visibleChange(this.current, image)
    this.history.push(image)

    return turn.expect === 'generated' ? generationProblems(change) : editProblems(change)
  }

  private undone(image: Buffer): string[] {
    this.history.pop()

    return this.sameAsCurrent(image) ? [] : ['undo did not return the previous image']
  }

  private lockChange(turn: ScriptedTurn, { locks }: ObservedTurn): string[] {
    const known = locks?.length ?? null
    const rules: [boolean, string][] = [
      [known !== null && turn.expect === 'locked' && known <= this.locks.length, 'no new lock was recorded'],
      [known !== null && turn.expect === 'unlocked' && known >= this.locks.length, 'no lock was released'],
    ]

    return rules.flatMap(([failed, problem]) => failed ? [problem] : [])
  }
}
