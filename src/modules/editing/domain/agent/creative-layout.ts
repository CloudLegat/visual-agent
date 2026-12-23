import { downscale, type Raster, type Size } from './raster'

export const CREATIVE_SIZES = ['1080x1080', '1200x628', '1080x1920'] as const
export type CreativeSize = (typeof CREATIVE_SIZES)[number]

export interface Placement {
  box: readonly [number, number, number, number]
  crop: readonly [number, number, number, number]
}

export function sizeOf(size: string): Size {
  const [width, height] = size.split('x').map(Number)

  return { height: height ?? 0, width: width ?? 0 }
}

function cropRaster(raster: Raster, [left, top, width, height]: Placement['crop']): Raster {
  const data = new Uint8Array(width * height * 4)
  const stride = width * 4
  for (let row = 0; row < height; row++) {
    const start = ((top + row) * raster.width + left) * 4
    data.set(raster.data.subarray(start, start + stride), row * stride)
  }

  return { data, height, width }
}

function inside([left, top, width, height]: Placement['crop'], bounds: Size): boolean {
  return left >= 0 && top >= 0 && width > 0 && height > 0 && left + width <= bounds.width && top + height <= bounds.height
}

const MAX_UPSCALE = 2

function scaledPlacement(placement: Placement, bounds: { canvas: Size, source: Size }): boolean {
  const [, , cropWidth, cropHeight] = placement.crop
  const [, , width, height] = placement.box
  const skew = Math.abs(width * cropHeight - height * cropWidth)

  return inside(placement.crop, bounds.source) && inside(placement.box, bounds.canvas) && width <= cropWidth * MAX_UPSCALE + 1 && height <= cropHeight * MAX_UPSCALE + 1 && skew <= Math.max(cropWidth, cropHeight) * MAX_UPSCALE
}

interface Axis {
  first: Int32Array
  fraction: Int32Array
  second: Int32Array
}

function entry(source: number, { index, target }: { index: number, target: number }): [number, number, number] {
  const position = Math.floor((Math.max((2 * index + 1) * source - target, 0) * 256) / (2 * target))
  if ((position >> 8) >= source - 1) return [source - 1, source - 1, 0]

  return [position >> 8, Math.min((position >> 8) + 1, source - 1), position & 255]
}

function axis(source: number, target: number): Axis {
  const table = { first: new Int32Array(target), fraction: new Int32Array(target), second: new Int32Array(target) }
  for (let index = 0; index < target; index++) {
    const [first, second, fraction] = entry(source, { index, target })
    table.first[index] = first
    table.second[index] = second
    table.fraction[index] = fraction
  }

  return table
}

function blend(raster: Raster, sample: { columns: [number, number, number], rows: [number, number, number] }): (channel: number) => number {
  const [x0, x1, fx] = sample.columns
  const [y0, y1, fy] = sample.rows
  const offset = (row: number, column: number): number => (row * raster.width + column) * 4
  const [topLeft, topRight, bottomLeft, bottomRight] = [offset(y0, x0), offset(y0, x1), offset(y1, x0), offset(y1, x1)]
  const data = raster.data

  return (channel) => {
    const top = (data[topLeft + channel] ?? 0) * (256 - fx) + (data[topRight + channel] ?? 0) * fx
    const bottom = (data[bottomLeft + channel] ?? 0) * (256 - fx) + (data[bottomRight + channel] ?? 0) * fx

    return (top * (256 - fy) + bottom * fy + 32768) >> 16
  }
}

function pick(table: Axis, index: number): [number, number, number] {
  return [table.first[index] ?? 0, table.second[index] ?? 0, table.fraction[index] ?? 0]
}

function upscale(raster: Raster, target: Size): Raster {
  const columns = axis(raster.width, target.width)
  const rows = axis(raster.height, target.height)
  const data = new Uint8Array(target.width * target.height * 4)
  for (let pixel = 0; pixel < target.width * target.height; pixel++) {
    const value = blend(raster, { columns: pick(columns, pixel % target.width), rows: pick(rows, (pixel / target.width) | 0) })
    for (let channel = 0; channel < 4; channel++) data[pixel * 4 + channel] = value(channel)
  }

  return { data, height: target.height, width: target.width }
}

function scaled(raster: Raster, target: Size): Raster {
  return target.width > raster.width || target.height > raster.height ? upscale(raster, target) : downscale(raster, target)
}

function samePixel(first: Uint8Array, second: { data: Uint8Array, offset: number, pixel: number }): boolean {
  const at = second.pixel * 4

  return first[at] === second.data[second.offset] && first[at + 1] === second.data[second.offset + 1] && first[at + 2] === second.data[second.offset + 2]
}

interface Part {
  expected: Raster
  left: number
  mask: Uint8Array
  top: number
}

function pixelState(canvas: Raster, { part, pixel }: { part: Part, pixel: number }): number {
  const { expected, left, mask, top } = part
  if (mask[pixel] === 0) return 0
  const offset = ((top + ((pixel / expected.width) | 0)) * canvas.width + left + (pixel % expected.width)) * 4

  return samePixel(expected.data, { data: canvas.data, offset, pixel }) ? 1 : -1
}

function maskedMatch(canvas: Raster, part: Part): number {
  let covered = 0
  for (let pixel = 0; pixel < part.mask.length; pixel++) {
    const state = pixelState(canvas, { part, pixel })
    if (state < 0) return -1
    covered += state
  }

  return covered / part.mask.length
}

export function placedPart(canvas: Raster, part: { mask: Uint8Array, placement: Placement, source: Raster }): number {
  const { mask, placement, source } = part
  if (!scaledPlacement(placement, { canvas, source })) return -1
  const [left, top, width, height] = placement.box
  if (mask.length !== width * height) return -1
  const expected = scaled(cropRaster(source, placement.crop), { height, width })

  return maskedMatch(canvas, { expected, left, mask, top })
}
