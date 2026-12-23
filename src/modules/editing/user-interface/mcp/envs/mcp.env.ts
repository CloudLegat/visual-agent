import { createZodDto } from 'nestjs-zod'
import { z } from 'zod'

export class McpEnv extends createZodDto(
  z.object({
    MCP_IMAGE_ROOT: z.string().min(1).default('/app/artifacts'),
    MCP_OWNER_ID: z.string().regex(/^local:[\w.-]{1,48}$/, 'MCP_OWNER_ID must look like local:<name>').default('local:mcp'),
    MCP_TURN_TIMEOUT_MS: z.coerce.number().int().min(1000).default(2_400_000),
  }),
) {}
