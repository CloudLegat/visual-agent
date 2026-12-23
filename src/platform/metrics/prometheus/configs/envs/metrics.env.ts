import { createZodDto } from 'nestjs-zod'
import { z } from 'zod'

export class MetricsEnv extends createZodDto(
  z.object({
    METRICS_PORT: z.coerce.number().int().min(0).max(65535).default(9464),
  }),
) {}
