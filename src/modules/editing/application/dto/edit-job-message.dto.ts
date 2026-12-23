import { z } from 'zod'

export const editJobMessageSchema = z.object({
  attempt: z.number().int().min(1),
  jobId: z.uuid(),
})

export type EditJobMessage = z.infer<typeof editJobMessageSchema>

export const jobFinishedMessageSchema = z.object({
  jobId: z.uuid(),
  ownerId: z.string().min(1).max(64),
  sessionId: z.uuid(),
})

export type JobFinishedMessage = z.infer<typeof jobFinishedMessageSchema>
