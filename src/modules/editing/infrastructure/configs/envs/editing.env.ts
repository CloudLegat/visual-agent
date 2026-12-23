import { createZodDto } from 'nestjs-zod'
import { z } from 'zod'

const LEASE_HEADROOM_MS = 60_000

export class EditingEnv extends createZodDto(
  z.object({
    AGENT_LEASE_MS: z.coerce.number().int().min(10_000).default(2_100_000),
    AGENT_PLAN_TIMEOUT_MS: z.coerce.number().int().min(1000).default(150_000),
    AGENT_RENDER_TIMEOUT_MS: z.coerce.number().int().min(1000).default(720_000),
    AGENT_TURN_BUDGET_MS: z.coerce.number().int().min(1000).default(1_800_000),
    JOB_LEASE_MS: z.coerce.number().int().min(10_000).default(360_000),
    JOB_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
    JOB_STUCK_MS: z.coerce.number().int().min(10_000).default(600_000),
  }).refine((env) => env.AGENT_TURN_BUDGET_MS + LEASE_HEADROOM_MS <= env.AGENT_LEASE_MS, 'AGENT_LEASE_MS must exceed AGENT_TURN_BUDGET_MS by at least 60 s'),
) {}

export class MlEnv extends createZodDto(
  z.object({
    ML_BASE_URL: z.url({ protocol: /^https?$/ }).default('http://host.docker.internal:8787'),
    ML_TIMEOUT_MS: z.coerce.number().int().min(1000).default(300_000),
  }),
) {}
