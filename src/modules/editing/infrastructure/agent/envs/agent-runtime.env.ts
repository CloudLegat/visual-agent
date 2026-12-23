import { createZodDto } from 'nestjs-zod'
import { z } from 'zod'

export class AgentRuntimeEnv extends createZodDto(
  z.object({
    AGENT_RUNTIME_URL: z.url({ protocol: /^https?$/ }).default('http://host.docker.internal:8788'),
  }),
) {}
