import type { AgentTurnRecord, StoredImage } from '@/modules/editing/application/ports/editing-store.port'
import type { ImageCodecPort } from '@/modules/editing/application/ports/image-codec.port'

import { isAllLabel, labelsMatch, normalizeLabel } from '@/modules/editing/domain/agent/lock-label'
import { BOX_SCALE, type Box, MUTATING_TOOLS, type PlanStep } from '@/modules/editing/domain/agent/plan-step'
import { type Mask, maskToRaster, type Raster, unionMasks } from '@/modules/editing/domain/agent/raster'
import { inspectPng } from '@/modules/editing/domain/image-format'

import { doneReply, type ExecutedStep } from './agent-reply'

export interface ActiveLock {
  id: string | null
  label: string
  mask: Mask
}

export interface Working {
  png: Buffer
  raster: Raster
}

interface Move {
  dx: number
  dy: number
  height: number
  target: string
  width: number
}

function storedPng(bytes: Buffer): StoredImage {
  return { bytes, info: inspectPng(bytes).unwrap() }
}

function clamp(value: number): number {
  return Math.min(BOX_SCALE, Math.max(0, Math.round(value)))
}

function shiftBox(box: Box, move: Move): Box {
  const dx = (move.dx / move.width) * BOX_SCALE
  const dy = (move.dy / move.height) * BOX_SCALE

  return [clamp(box[0] + dx), clamp(box[1] + dy), clamp(box[2] + dx), clamp(box[3] + dy)]
}

export class TurnState {
  public readonly executed: ExecutedStep[] = []
  public readonly faults: object[] = []
  private changed = false
  private readonly moves: Move[] = []
  private readonly newLocks: { label: string, mask: Mask }[] = []
  private readonly released: string[] = []

  public constructor(
    private current: Working,
    private readonly context: { focus: string | null, locks: ActiveLock[] },
  ) {}

  public get image(): Working {
    return this.current
  }

  public get lockLabels(): string[] {
    return this.context.locks.map(({ label }) => label)
  }

  public get focus(): string | null {
    return this.context.focus
  }

  public accept(step: PlanStep, output: { mask: Mask | null, working: Working }): void {
    this.executed.push({ step })
    if (step.tool === 'lock' && output.mask !== null) this.lock(step.target ?? '', output.mask)
    if (!MUTATING_TOOLS.has(step.tool)) return
    this.current = output.working
    this.changed = true
    this.context.focus = step.target ?? this.context.focus
    if (step.tool === 'move') this.moves.push({ dx: step.dx ?? 0, dy: step.dy ?? 0, height: output.working.raster.height, target: step.target ?? '', width: output.working.raster.width })
  }

  public adjust(step: PlanStep): PlanStep {
    const { box, target } = step
    if (box === undefined || target === undefined) return step
    const moves = this.moves.filter((move) => labelsMatch(move.target, target))

    return { ...step, box: moves.reduce(shiftBox, box) }
  }

  public lockedMask(): Mask | null {
    return unionMasks(this.context.locks.map(({ mask }) => mask), this.current.raster)
  }

  public record(codec: ImageCodecPort, turn: object): AgentTurnRecord {
    return {
      focus: this.context.focus,
      image: this.changed ? storedPng(this.current.png) : null,
      newLocks: this.newLocks.map(({ label, mask }) => ({ label, mask: storedPng(codec.encodePng(maskToRaster(mask), { gray: true })) })),
      outcome: 'applied',
      releasedLockIds: this.released,
      reply: doneReply(this.executed),
      turn: { ...turn, executed: this.executed.map(({ step }) => step.tool), faults: this.faults },
    }
  }

  public unlock(step: PlanStep): void {
    const target = step.target ?? ''
    const matches = (label: string): boolean => isAllLabel(target) || labelsMatch(label, target)
    const unlocked = this.context.locks.filter(({ label }) => matches(label))
    this.context.locks = this.context.locks.filter((lock) => !unlocked.includes(lock))
    this.released.push(...unlocked.flatMap(({ id }) => id === null ? [] : [id]))
    this.newLocks.splice(0, this.newLocks.length, ...this.newLocks.filter(({ label }) => !matches(label)))
    this.executed.push({ step, unlocked: unlocked.length })
  }

  private lock(target: string, mask: Mask): void {
    const label = normalizeLabel(target)
    this.context.locks.push({ id: null, label, mask })
    this.newLocks.push({ label, mask })
  }
}
