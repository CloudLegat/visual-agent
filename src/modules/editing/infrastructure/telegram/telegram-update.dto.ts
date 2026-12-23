import { z } from 'zod'

const chatSchema = z.object({ id: z.number().int(), type: z.string() })
const userSchema = z.object({ id: z.number().int() })

const photoSizeSchema = z.object({
  file_id: z.string().min(1),
  file_size: z.number().int().optional(),
  height: z.number().int(),
  width: z.number().int(),
})

const documentSchema = z.object({
  file_id: z.string().min(1),
  file_size: z.number().int().optional(),
  mime_type: z.string().optional(),
})

const telegramMessageSchema = z.object({
  caption: z.string().optional(),
  chat: chatSchema,
  document: documentSchema.optional(),
  from: userSchema.optional(),
  message_id: z.number().int(),
  photo: z.array(photoSizeSchema).optional(),
  text: z.string().optional(),
})

const telegramCallbackSchema = z.object({
  data: z.string().optional(),
  from: userSchema,
  id: z.string().min(1),
  message: z.object({ chat: chatSchema, message_id: z.number().int() }).optional(),
})

export const telegramUpdateSchema = z.object({
  callback_query: telegramCallbackSchema.optional(),
  message: telegramMessageSchema.optional(),
  update_id: z.number().int(),
})

export type TelegramMessage = z.infer<typeof telegramMessageSchema>
export type TelegramCallback = z.infer<typeof telegramCallbackSchema>
export type TelegramUpdate = z.infer<typeof telegramUpdateSchema>

interface InlineButton {
  callback_data: string
  text: string
}

export type InlineKeyboard = InlineButton[][]
