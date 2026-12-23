import { createZodDto } from 'nestjs-zod'
import { z } from 'zod'

import { MAX_IMAGE_BYTES } from '@/modules/editing/domain/image-format'

const accessCodes = z.string({ error: 'WEB_ACCESS_CODES is required' })
  .transform((value) => value.split(',').map((code) => code.trim()).filter((code) => code !== ''))
  .pipe(z.array(z.string().min(8, 'Each access code needs at least 8 characters')).min(1, 'WEB_ACCESS_CODES is required'))

export class WebEnv extends createZodDto(
  z.object({
    WEB_ACCESS_CODES: accessCodes,
    WEB_BASE_PATH: z.string().regex(/^\/[\w-]+$/).default('/visual-agent'),
    WEB_HOST: z.string().min(1).default('127.0.0.1'),
    WEB_MAX_UPLOAD_BYTES: z.coerce.number().int().min(1024).max(MAX_IMAGE_BYTES).default(10 * 1024 * 1024),
    WEB_PORT: z.coerce.number().int().min(1).max(65_535).default(8790),
    WEB_STATIC_DIR: z.string().min(1).optional(),
  }),
) {}
