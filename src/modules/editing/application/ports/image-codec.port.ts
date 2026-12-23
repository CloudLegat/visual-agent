import type { Result } from 'oxide.ts'

import type { Raster } from '@/modules/editing/domain/agent/raster'
import type { UnsupportedImageError } from '@/modules/editing/domain/errors/unsupported-image.error'

export const IMAGE_CODEC_PORT = Symbol('IMAGE_CODEC_PORT')

export interface ImageCodecPort {
  decode(bytes: Buffer): Result<Raster, UnsupportedImageError>
  encodePng(raster: Raster, options: { gray: boolean }): Buffer
}
