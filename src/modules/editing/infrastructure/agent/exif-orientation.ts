import type { Raster } from '@/modules/editing/domain/agent/raster'

interface Point {
  col: number
  row: number
}

type SourceOf = (point: Point, size: { height: number, width: number }) => Point

const transforms: Record<number, SourceOf> = {
  2: ({ col, row }, { width }) => ({ col: width - 1 - col, row }),
  3: ({ col, row }, { height, width }) => ({ col: width - 1 - col, row: height - 1 - row }),
  4: ({ col, row }, { height }) => ({ col, row: height - 1 - row }),
  5: ({ col, row }) => ({ col: row, row: col }),
  6: ({ col, row }, { height }) => ({ col: row, row: height - 1 - col }),
  7: ({ col, row }, { height, width }) => ({ col: width - 1 - row, row: height - 1 - col }),
  8: ({ col, row }, { width }) => ({ col: width - 1 - row, row: col }),
}

const EXIF_HEADER = 'Exif\0\0'
const ORIENTATION_TAG = 0x0112

function tiffOrientation(view: DataView, tiff: number): number {
  const little = view.getUint16(tiff) === 0x4949
  const ifd = tiff + view.getUint32(tiff + 4, little)
  const entries = view.getUint16(ifd, little)
  for (let entry = 0; entry < entries; entry++) {
    const offset = ifd + 2 + entry * 12
    if (view.getUint16(offset, little) === ORIENTATION_TAG) return view.getUint16(offset + 8, little)
  }

  return 1
}

function app1Orientation(bytes: Buffer, offset: number): number | undefined {
  const isExif = bytes.toString('latin1', offset + 4, offset + 10) === EXIF_HEADER
  if (bytes[offset + 1] !== 0xe1 || !isExif) return undefined

  return tiffOrientation(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), offset + 10)
}

function isSegment(bytes: Buffer, offset: number): boolean {
  return offset + 10 < bytes.length && bytes[offset] === 0xff && bytes[offset + 1] !== 0xda
}

function scanOrientation(bytes: Buffer): number {
  for (let offset = 2; isSegment(bytes, offset); offset += 2 + bytes.readUInt16BE(offset + 2)) {
    const found = app1Orientation(bytes, offset)
    if (found !== undefined) return found
  }

  return 1
}

export function jpegOrientation(bytes: Buffer): number {
  try {
    return scanOrientation(bytes)
  } catch {
    return 1
  }
}

export function orient(raster: Raster, orientation: number): Raster {
  const transform = transforms[orientation]
  if (transform === undefined) return raster
  const swap = orientation >= 5
  const width = swap ? raster.height : raster.width
  const height = swap ? raster.width : raster.height
  const data = new Uint8Array(raster.data.length)
  for (let pixel = 0; pixel < width * height; pixel++) {
    const source = transform({ col: pixel % width, row: (pixel / width) | 0 }, raster)
    const from = (source.row * raster.width + source.col) * 4
    data.set(raster.data.subarray(from, from + 4), pixel * 4)
  }

  return { data, height, width }
}
