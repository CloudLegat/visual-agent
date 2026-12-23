import { BOX_SCALE, type Box, type PlanStep } from './plan-step'
import { boundingRect, changedFraction, expandRect, insideRect, type Mask, maskArea, type Raster, type Rect, type Size } from './raster'

export type RenderFault = 'collateral' | 'locked_changed' | 'no_change' | 'runtime_rejected' | 'size_mismatch' | 'target_not_found' | 'unexpected_change'

export interface RenderEvidence {
  after: Raster
  before: Raster
  locked: Mask | null
  mask: Mask | null
  step: PlanStep
  verified: boolean
}

const VISIBLE = 24
const NOOP_FRACTION = 0.0005
const COLLATERAL_MARGIN = 0.04
const MASK_REACH = 0.15
const MIN_LOCK_PIXELS = 16

const everywhere = (): boolean => true

function sameSize(evidence: RenderEvidence): boolean {
  return evidence.before.width === evidence.after.width && evidence.before.height === evidence.after.height
}

function unchanged(evidence: RenderEvidence): boolean {
  return changedFraction({ ...evidence, include: everywhere, threshold: 0 }) === 0
}

function visiblyChanged(evidence: RenderEvidence): boolean {
  return changedFraction({ ...evidence, include: everywhere, threshold: VISIBLE }) >= NOOP_FRACTION
}

function lockedChanged({ locked, ...evidence }: RenderEvidence): boolean {
  if (locked === null || maskArea(locked) === 0) return false

  return changedFraction({ ...evidence, include: (pixel) => locked.data[pixel] === 1, threshold: 0 }) > 0
}

function clampRect(rect: Rect, size: Size): Rect | null {
  const clamped = { x1: Math.max(0, rect.x1), x2: Math.min(size.width - 1, rect.x2), y1: Math.max(0, rect.y1), y2: Math.min(size.height - 1, rect.y2) }

  return clamped.x1 > clamped.x2 || clamped.y1 > clamped.y2 ? null : clamped
}

function boxRect(box: Box, size: Size): Rect | null {
  const scaleX = size.width / BOX_SCALE
  const scaleY = size.height / BOX_SCALE

  return clampRect({ x1: Math.floor(box[0] * scaleX), x2: Math.ceil(box[2] * scaleX), y1: Math.floor(box[1] * scaleY), y2: Math.ceil(box[3] * scaleY) }, size)
}

function intersect(first: Rect, second: Rect): Rect | null {
  const overlap = { x1: Math.max(first.x1, second.x1), x2: Math.min(first.x2, second.x2), y1: Math.max(first.y1, second.y1), y2: Math.min(first.y2, second.y2) }

  return overlap.x1 > overlap.x2 || overlap.y1 > overlap.y2 ? null : overlap
}

function destinationOf(source: Rect, { size, step }: { size: Size, step: PlanStep }): Rect | null {
  if (step.tool !== 'move') return source
  const dx = step.dx ?? 0
  const dy = step.dy ?? 0

  return clampRect({ x1: source.x1 + dx, x2: source.x2 + dx, y1: source.y1 + dy, y2: source.y2 + dy }, size)
}

function trustedMask(mask: Mask | null, { size, target }: { size: Size, target: Rect }): Rect | null {
  const rect = mask === null ? null : boundingRect(mask)
  if (rect === null || intersect(rect, target) === null) return null
  const width = Math.max(target.x2 - target.x1 + 1, Math.round(size.width * MASK_REACH))
  const height = Math.max(target.y2 - target.y1 + 1, Math.round(size.height * MASK_REACH))
  const reach = clampRect({ x1: target.x1 - width, x2: target.x2 + width, y1: target.y1 - height, y2: target.y2 + height }, size)

  return reach === null ? null : intersect(rect, reach)
}

function allowedRegions({ before: size, mask, step }: RenderEvidence): Rect[] | null {
  const source = step.box === undefined ? null : boxRect(step.box, size)
  if (source === null) return null
  const destination = destinationOf(source, { size, step })
  const regions = [source, destination, trustedMask(mask, { size, target: destination ?? source })]

  return regions.flatMap((rect) => rect === null ? [] : [expandRect(rect, { margin: COLLATERAL_MARGIN, size })])
}

function collateral(evidence: RenderEvidence): boolean {
  const regions = allowedRegions(evidence)
  if (regions === null) return true
  const insides = regions.map((rect) => insideRect(rect, evidence.before.width))
  const outside = (pixel: number): boolean => !insides.some((inside) => inside(pixel))

  return changedFraction({ ...evidence, include: outside, threshold: 0 }) > 0
}

function judgeGenerate(evidence: RenderEvidence): RenderFault | null {
  return sameSize(evidence) && !visiblyChanged(evidence) ? 'no_change' : null
}

function judgeReadOnly(evidence: RenderEvidence): RenderFault | null {
  if (!unchanged(evidence)) return 'unexpected_change'
  if (evidence.step.tool !== 'lock') return null

  return evidence.mask === null || maskArea(evidence.mask) < MIN_LOCK_PIXELS ? 'target_not_found' : null
}

function judgeEdit(evidence: RenderEvidence): RenderFault | null {
  if (lockedChanged(evidence)) return 'locked_changed'
  if (!visiblyChanged(evidence)) return 'no_change'

  return collateral(evidence) ? 'collateral' : null
}

export function judgeRender(evidence: RenderEvidence): RenderFault | null {
  if (!evidence.verified) return 'runtime_rejected'
  if (evidence.step.tool === 'generate') return judgeGenerate(evidence)
  if (!sameSize(evidence)) return 'size_mismatch'

  return evidence.step.tool === 'lock' || evidence.step.tool === 'inspect' ? judgeReadOnly(evidence) : judgeEdit(evidence)
}
