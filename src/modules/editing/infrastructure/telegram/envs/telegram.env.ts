import { createZodDto } from 'nestjs-zod'
import { z } from 'zod'

import { NOTIFICATION_ROUTES } from '@/modules/editing/domain/notification-route'

const routeSchema = z.object({ TELEGRAM_NOTIFY_ROUTE: z.enum(NOTIFICATION_ROUTES).default('telegram') })

export class TelegramRouteEnv extends createZodDto(routeSchema) {}

export class TelegramEnv extends createZodDto(
  routeSchema.extend({
    TELEGRAM_API_BASE_URL: z.url({ protocol: /^https?$/ }).default('https://api.telegram.org'),
    TELEGRAM_BOT_TOKEN: z.string().regex(/^[\w:-]+$/, 'TELEGRAM_BOT_TOKEN is required to run the bot'),
    TELEGRAM_POLL_TIMEOUT_SEC: z.coerce.number().int().min(0).max(50).default(25),
  }),
) {}
