import { Injectable } from '@nestjs/common'
import jpeg from 'jpeg-js'
import { Err, Ok, type Result } from 'oxide.ts'
import { PNG } from 'pngjs'

import type { ImageCodecPort } from '@/modules/editing/application/ports/image-codec.port'
import type { Raster } from '@/modules/editing/domain/agent/raster'

import { UnsupportedImageError } from '@/modules/editing/domain/errors/unsupported-image.error'
import { inspectImage } from '@/modules/editing/domain/image-format'

import { jpegOrientation, orient } from './exif-orientation'

const MAX_DECODE_MP = 33
const MAX_DECODE_MEMORY_MB = 400

function decodeJpeg(bytes: Buffer): Raster {
  const decoded = jpeg.decode(bytes, { formatAsRGBA: true, maxMemoryUsageInMB: MAX_DECODE_MEMORY_MB, maxResolutionInMP: MAX_DECODE_MP, useTArray: true })

  return orient({ data: decoded.data, height: decoded.height, width: decoded.width }, jpegOrientation(bytes))
}

function decodePng(bytes: Buffer): Raster {
  const decoded = PNG.sync.read(bytes)

  return { data: new Uint8Array(decoded.data), height: decoded.height, width: decoded.width }
}

const decoders: Partial<Record<string, (bytes: Buffer) => Raster>> = { 'image/jpeg': decodeJpeg, 'image/png': decodePng }

@Injectable()
export class ImageCodecAdapter implements ImageCodecPort {
  public decode(bytes: Buffer): Result<Raster, UnsupportedImageError> {
    const info = inspectImage(bytes)
    const decoder = info.isOk() ? decoders[info.unwrap().mime] : undefined
    if (decoder === undefined) return Err(new UnsupportedImageError())
    try {
      return Ok(decoder(bytes))
    } catch {
      return Err(new UnsupportedImageError())
    }
  }

  public encodePng(raster: Raster, { gray }: { gray: boolean }): Buffer {
    const png = new PNG({ height: raster.height, width: raster.width })
    png.data = Buffer.from(raster.data.buffer, raster.data.byteOffset, raster.data.byteLength)

    return PNG.sync.write(png, { colorType: gray ? 0 : 2, filterType: 1, inputColorType: 6 })
  }
}
