import { Err, Ok, type Result } from 'oxide.ts'

import { ImageTooLargeError } from './errors/image-too-large.error'
import { UnsupportedImageError } from './errors/unsupported-image.error'

export type ImageMime = 'image/jpeg' | 'image/png' | 'image/webp'

export interface ImageInfo {
  height: number
  mime: ImageMime
  width: number
}

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024
const MAX_IMAGE_PIXELS = 32_000_000
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const JPEG_FRAME_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf])

type Dimensions = Omit<ImageInfo, 'mime'>

function ascii(bytes: Uint8Array, range: { end: number, start: number }): string {
  return String.fromCharCode(...bytes.subarray(range.start, range.end))
}

function pngDimensions(view: DataView): Dimensions | undefined {
  const signed = PNG_SIGNATURE.every((byte, index) => view.byteLength > index && view.getUint8(index) === byte)
  if (!signed || view.byteLength < 24) return undefined

  return { height: view.getUint32(20), width: view.getUint32(16) }
}

function jpegFrame(view: DataView, offset: number): Dimensions | undefined {
  if (offset + 9 > view.byteLength) return undefined

  return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) }
}

function isSegment(view: DataView, offset: number): boolean {
  return offset + 4 <= view.byteLength && view.getUint8(offset) === 0xff
}

function jpegDimensions(view: DataView): Dimensions | undefined {
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return undefined
  let offset = 2
  while (isSegment(view, offset) && !JPEG_FRAME_MARKERS.has(view.getUint8(offset + 1))) offset += 2 + view.getUint16(offset + 2)

  return isSegment(view, offset) ? jpegFrame(view, offset) : undefined
}

function webpChunk(view: DataView, chunk: string): Dimensions | undefined {
  const uint24 = (offset: number): number => view.getUint16(offset, true) + view.getUint8(offset + 2) * 0x10000
  const bits = view.byteLength >= 25 ? view.getUint32(21, true) : 0
  const readers: Record<string, () => Dimensions> = {
    'VP8 ': () => ({ height: view.getUint16(28, true) & 0x3fff, width: view.getUint16(26, true) & 0x3fff }),
    'VP8L': () => ({ height: ((bits >>> 14) & 0x3fff) + 1, width: (bits & 0x3fff) + 1 }),
    'VP8X': () => ({ height: uint24(27) + 1, width: uint24(24) + 1 }),
  }

  return readers[chunk]?.()
}

function webpDimensions(bytes: Uint8Array, view: DataView): Dimensions | undefined {
  if (bytes.byteLength < 30 || ascii(bytes, { end: 4, start: 0 }) !== 'RIFF' || ascii(bytes, { end: 12, start: 8 }) !== 'WEBP') return undefined

  return webpChunk(view, ascii(bytes, { end: 16, start: 12 }))
}

function detect(bytes: Uint8Array): ImageInfo | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const png = pngDimensions(view)
  if (png !== undefined) return { ...png, mime: 'image/png' }
  const jpeg = jpegDimensions(view)
  if (jpeg !== undefined) return { ...jpeg, mime: 'image/jpeg' }
  const webp = webpDimensions(bytes, view)

  return webp === undefined ? undefined : { ...webp, mime: 'image/webp' }
}

export function inspectImage(bytes: Uint8Array): Result<ImageInfo, ImageTooLargeError | UnsupportedImageError> {
  if (bytes.byteLength > MAX_IMAGE_BYTES) return Err(new ImageTooLargeError('15 MB'))
  const info = detect(bytes)
  if (info === undefined || info.width < 1 || info.height < 1) return Err(new UnsupportedImageError())
  if (info.width * info.height > MAX_IMAGE_PIXELS) return Err(new ImageTooLargeError('32 megapixel'))

  return Ok(info)
}

export function inspectPng(bytes: Uint8Array): Result<ImageInfo, ImageTooLargeError | UnsupportedImageError> {
  return inspectImage(bytes).andThen((info) => info.mime === 'image/png' ? Ok(info) : Err(new UnsupportedImageError()))
}
