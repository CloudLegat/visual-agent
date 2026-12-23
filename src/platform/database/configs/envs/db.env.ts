import { createZodDto } from 'nestjs-zod'
import { z } from 'zod'

export class DbEnv extends createZodDto(
  z.object({
    DB_DATABASE: z.string(),
    DB_HOST: z.string(),
    DB_PASSWORD: z.string().optional().default(''),
    DB_POOL_SIZE: z.coerce.number().int().positive().default(20),
    DB_PORT: z.coerce.number().int().min(1).max(65535),
    DB_SSL: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    DB_SSL_CA: z.string().min(1).optional(),
    DB_USERNAME: z.string(),
  }),
) {}
