import { describe, expect, it } from 'vitest'

import { solidPng } from '@/libs/fake/png'
import { ImageTooLargeError } from '@/modules/editing/domain/errors/image-too-large.error'
import { UnsupportedImageError } from '@/modules/editing/domain/errors/unsupported-image.error'
import { inspectImage, inspectPng } from '@/modules/editing/domain/image-format'

function jpeg(width: number, height: number): Buffer {
  const app0 = [0xff, 0xe0, 0x00, 0x10, ...Array.from({ length: 14 }, () => 0)]
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03]

  return Buffer.from([0xff, 0xd8, ...app0, ...sof, ...Array.from({ length: 9 }, () => 0)])
}

function webpLossless(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(30)
  bytes.write('RIFF', 0, 'ascii')
  bytes.write('WEBPVP8L', 8, 'ascii')
  bytes[20] = 0x2f
  bytes.writeUInt32LE((width - 1) | ((height - 1) << 14), 21)

  return bytes
}

describe('inspectImage', () => {
  it('reads dimensions of PNG, JPEG, and WebP uploads', () => {
    expect(inspectImage(solidPng({ height: 3, rgb: [0, 0, 0], width: 5 })).unwrap()).toEqual({ height: 3, mime: 'image/png', width: 5 })
    expect(inspectImage(jpeg(4380, 2920)).unwrap()).toEqual({ height: 2920, mime: 'image/jpeg', width: 4380 })
    expect(inspectImage(webpLossless(640, 480)).unwrap()).toEqual({ height: 480, mime: 'image/webp', width: 640 })
  })

  it('rejects non-images, oversized images, and non-PNG ML output', () => {
    expect(inspectImage(Buffer.from('%PDF-1.7')).unwrapErr()).toBeInstanceOf(UnsupportedImageError)
    expect(inspectImage(jpeg(10_000, 10_000)).unwrapErr()).toBeInstanceOf(ImageTooLargeError)
    expect(inspectPng(jpeg(10, 10)).unwrapErr()).toBeInstanceOf(UnsupportedImageError)
  })
})
