export interface Raster {
  data: Uint8Array
  height: number
  width: number
}

export interface Mask {
  data: Uint8Array
  height: number
  width: number
}

export interface Size {
  height: number
  width: number
}

export interface Rect {
  x1: number
  x2: number
  y1: number
  y2: number
}

const WORKING_EDGE = 1024
const MASK_THRESHOLD = 128

export function workingSize({ height, width }: Size): Size {
  const scale = Math.min(1, WORKING_EDGE / Math.max(width, height))

  return { height: Math.max(1, Math.round(height * scale)), width: Math.max(1, Math.round(width * scale)) }
}

export function fitSize(size: Size, box: Size): Size {
  const scale = Math.min(1, box.width / size.width, box.height / size.height)

  return { height: Math.max(1, Math.round(size.height * scale)), width: Math.max(1, Math.round(size.width * scale)) }
}

export function flattenAlpha(raster: Raster): Raster {
  const source = raster.data
  const data = new Uint8Array(source.length)
  for (let offset = 0; offset < source.length; offset += 4) {
    const alpha = source[offset + 3] ?? 255
    const background = 255 * (255 - alpha)
    data[offset] = ((source[offset] ?? 0) * alpha + background) / 255
    data[offset + 1] = ((source[offset + 1] ?? 0) * alpha + background) / 255
    data[offset + 2] = ((source[offset + 2] ?? 0) * alpha + background) / 255
    data[offset + 3] = 255
  }

  return { ...raster, data }
}

function binOf(pixel: number, { raster, target }: { raster: Size, target: Size }): number {
  const row = (((pixel / raster.width) | 0) * target.height / raster.height) | 0

  return row * target.width + (((pixel % raster.width) * target.width / raster.width) | 0)
}

export function downscale(raster: Raster, target: Size): Raster {
  if (target.width === raster.width && target.height === raster.height) return raster
  const sums = new Float64Array(target.width * target.height * 4)
  const counts = new Float64Array(target.width * target.height)
  const source = raster.data
  for (let pixel = 0; pixel < raster.width * raster.height; pixel++) {
    const bin = binOf(pixel, { raster, target })
    counts[bin] = (counts[bin] ?? 0) + 1
    sums[bin * 4] = (sums[bin * 4] ?? 0) + (source[pixel * 4] ?? 0)
    sums[bin * 4 + 1] = (sums[bin * 4 + 1] ?? 0) + (source[pixel * 4 + 1] ?? 0)
    sums[bin * 4 + 2] = (sums[bin * 4 + 2] ?? 0) + (source[pixel * 4 + 2] ?? 0)
    sums[bin * 4 + 3] = (sums[bin * 4 + 3] ?? 0) + (source[pixel * 4 + 3] ?? 0)
  }

  const data = new Uint8Array(sums.length)
  for (let index = 0; index < sums.length; index++) data[index] = ((sums[index] ?? 0) / (counts[index >> 2] ?? 1) + 0.5) | 0

  return { data, height: target.height, width: target.width }
}

export function maskOf(raster: Raster): Mask {
  const data = new Uint8Array(raster.width * raster.height)
  for (let pixel = 0; pixel < data.length; pixel++) data[pixel] = (raster.data[pixel * 4] ?? 0) >= MASK_THRESHOLD ? 1 : 0

  return { data, height: raster.height, width: raster.width }
}

export function resizeMask(mask: Mask, size: Size): Mask {
  if (mask.width === size.width && mask.height === size.height) return mask
  const data = new Uint8Array(size.width * size.height)
  for (let pixel = 0; pixel < data.length; pixel++) {
    const sourceX = (((pixel % size.width) + 0.5) * mask.width / size.width) | 0
    const sourceY = ((((pixel / size.width) | 0) + 0.5) * mask.height / size.height) | 0
    data[pixel] = mask.data[sourceY * mask.width + sourceX] ?? 0
  }

  return { ...size, data }
}

export function unionMasks(masks: readonly Mask[], size: Size): Mask | null {
  if (masks.length === 0) return null
  const data = new Uint8Array(size.width * size.height)
  for (const mask of masks) resizeMask(mask, size).data.forEach((value, pixel) => { data[pixel] = (data[pixel] ?? 0) | value })

  return { ...size, data }
}

export function maskArea(mask: Mask): number {
  return mask.data.reduce((sum, value) => sum + value, 0)
}

export function maskToRaster(mask: Mask): Raster {
  const data = new Uint8Array(mask.data.length * 4)
  for (let pixel = 0; pixel < mask.data.length; pixel++) {
    const value = (mask.data[pixel] ?? 0) * 255
    data[pixel * 4] = value
    data[pixel * 4 + 1] = value
    data[pixel * 4 + 2] = value
    data[pixel * 4 + 3] = 255
  }

  return { data, height: mask.height, width: mask.width }
}

function grow(rect: Rect, { col, row }: { col: number, row: number }): Rect {
  return { x1: col < rect.x1 ? col : rect.x1, x2: col > rect.x2 ? col : rect.x2, y1: row < rect.y1 ? row : rect.y1, y2: row > rect.y2 ? row : rect.y2 }
}

export function boundingRect(mask: Mask): Rect | null {
  let rect: Rect = { x1: mask.width, x2: -1, y1: mask.height, y2: -1 }
  mask.data.forEach((value, pixel) => {
    if (value !== 0) rect = grow(rect, { col: pixel % mask.width, row: (pixel / mask.width) | 0 })
  })

  return rect.x2 < 0 ? null : rect
}

export function expandRect(rect: Rect, { margin, size }: { margin: number, size: Size }): Rect {
  const dx = Math.round(size.width * margin)
  const dy = Math.round(size.height * margin)

  return { x1: Math.max(0, rect.x1 - dx), x2: Math.min(size.width - 1, rect.x2 + dx), y1: Math.max(0, rect.y1 - dy), y2: Math.min(size.height - 1, rect.y2 + dy) }
}

function largest(first: number, second: number): number {
  return first > second ? first : second
}

function channelDelta(before: Raster, { after, pixel }: { after: Raster, pixel: number }): number {
  const offset = pixel * 4
  const red = (before.data[offset] ?? 0) - (after.data[offset] ?? 0)
  const green = (before.data[offset + 1] ?? 0) - (after.data[offset + 1] ?? 0)
  const blue = (before.data[offset + 2] ?? 0) - (after.data[offset + 2] ?? 0)

  return largest(largest(red, -red), largest(largest(green, -green), largest(blue, -blue)))
}

export interface ChangeQuery {
  after: Raster
  before: Raster
  include: (pixel: number) => boolean
  threshold: number
}

interface Tally {
  changed: number
  total: number
}

function tally(query: ChangeQuery, { counts, pixel }: { counts: Tally, pixel: number }): void {
  if (!query.include(pixel)) return
  counts.total += 1
  counts.changed += channelDelta(query.before, { after: query.after, pixel }) > query.threshold ? 1 : 0
}

export function changedFraction(query: ChangeQuery): number {
  const counts = { changed: 0, total: 0 }
  for (let pixel = 0; pixel < query.before.width * query.before.height; pixel++) tally(query, { counts, pixel })

  return counts.total === 0 ? 0 : counts.changed / counts.total
}

export function insideRect(rect: Rect, width: number): (pixel: number) => boolean {
  return (pixel) => {
    const col = pixel % width
    const row = (pixel / width) | 0

    return col >= rect.x1 && col <= rect.x2 && row >= rect.y1 && row <= rect.y2
  }
}
