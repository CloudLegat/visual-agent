import { describe, expect, it } from 'vitest'

import type { PlanStep } from '../plan-step'
import type { Mask, Raster } from '../raster'

import { judgeRender } from '../render-check'

const size = { height: 100, width: 100 }
type Area = (col: number, row: number) => boolean

function raster(paint: (col: number, row: number) => number): Raster {
  const data = new Uint8Array(size.width * size.height * 4)
  for (let pixel = 0; pixel < size.width * size.height; pixel++) {
    data.fill(paint(pixel % size.width, Math.floor(pixel / size.width)), pixel * 4, pixel * 4 + 3)
    data[pixel * 4 + 3] = 255
  }

  return { ...size, data }
}

function mask(area: Area): Mask {
  return { ...size, data: Uint8Array.from({ length: size.width * size.height }, (_value, pixel) => area(pixel % size.width, Math.floor(pixel / size.width)) ? 1 : 0) }
}

const rect = (x1: number, y1: number, x2: number, y2: number): Area => (col, row) => col >= x1 && col < x2 && row >= y1 && row < y2
const before = raster(() => 100)
const painted = (...areas: Area[]): Raster => raster((col, row) => areas.some((area) => area(col, row)) ? 200 : 100)
const remove: PlanStep = { box: [100, 100, 300, 300], target: 'кот', tool: 'remove' }
const move: PlanStep = { box: [100, 100, 300, 300], dx: 50, dy: 0, target: 'кот', tool: 'move' }
const replace: PlanStep = { box: [100, 100, 150, 300], prompt: 'жираф', target: 'столб', tool: 'replace' }

describe('judgeRender', () => {
  it('accepts an edit inside the step box and refuses unverified or no-op renders', () => {
    expect(judgeRender({ after: painted(rect(10, 10, 30, 30)), before, locked: null, mask: null, step: remove, verified: true })).toBeNull()
    expect(judgeRender({ after: before, before, locked: null, mask: null, step: remove, verified: true })).toBe('no_change')
    expect(judgeRender({ after: painted(rect(10, 10, 30, 30)), before, locked: null, mask: null, step: remove, verified: false })).toBe('runtime_rejected')
  })

  it('requires locked pixels to stay exactly equal', () => {
    const locked = mask(rect(60, 60, 90, 90))
    const nudged = raster((col, row) => rect(10, 10, 30, 30)(col, row) ? 200 : col === 70 && row === 70 ? 101 : 100)
    expect(judgeRender({ after: nudged, before, locked, mask: null, step: remove, verified: true })).toBe('locked_changed')
    expect(judgeRender({ after: nudged, before, locked: null, mask: null, step: remove, verified: true })).toBe('collateral')
  })

  it('allows a move to change both the source and the destination, but nothing far away', () => {
    expect(judgeRender({ after: painted(rect(10, 10, 30, 30), rect(60, 10, 80, 30)), before, locked: null, mask: mask(rect(60, 10, 80, 30)), step: move, verified: true })).toBeNull()
    expect(judgeRender({ after: painted(rect(10, 10, 30, 30), rect(10, 70, 40, 100)), before, locked: null, mask: null, step: move, verified: true })).toBe('collateral')
  })

  it('lets a narrow replacement grow only as far as a returned mask that overlaps the target', () => {
    const wider = rect(2, 5, 28, 35)
    expect(judgeRender({ after: painted(wider), before, locked: null, mask: mask(wider), step: replace, verified: true })).toBeNull()
    expect(judgeRender({ after: painted(wider), before, locked: null, mask: null, step: replace, verified: true })).toBe('collateral')
    const elsewhere = rect(60, 60, 95, 95)
    expect(judgeRender({ after: painted(rect(10, 10, 15, 30), elsewhere), before, locked: null, mask: mask(elsewhere), step: replace, verified: true })).toBe('collateral')
    const everything = (): boolean => true
    expect(judgeRender({ after: painted(everything), before, locked: null, mask: mask(everything), step: replace, verified: true })).toBe('collateral')
  })

  it('refuses a lock that changed the image or found nothing', () => {
    const lock: PlanStep = { box: [0, 0, 500, 500], target: 'кот', tool: 'lock' }
    expect(judgeRender({ after: before, before, locked: null, mask: mask(rect(0, 0, 50, 50)), step: lock, verified: true })).toBeNull()
    expect(judgeRender({ after: before, before, locked: null, mask: mask(() => false), step: lock, verified: true })).toBe('target_not_found')
    expect(judgeRender({ after: painted(rect(0, 0, 50, 50)), before, locked: null, mask: mask(rect(0, 0, 50, 50)), step: lock, verified: true })).toBe('unexpected_change')
  })
})
