import { z } from 'zod'

import { CREATIVE_SIZES } from '@/modules/editing/domain/agent/creative-layout'
import { AGENT_TOOLS, BOX_SCALE, MAX_PLAN_STEPS, MAX_PROMPT_LENGTH, MAX_TARGET_LENGTH } from '@/modules/editing/domain/agent/plan-step'

const coordinate = z.number().int().min(0).max(BOX_SCALE)
const offset = z.number().int().min(-1024).max(1024)
const base64 = z.string().min(1).regex(/^[A-Za-z\d+/]+={0,2}$/)

const planStepSchema = z.object({
  box: z.tuple([coordinate, coordinate, coordinate, coordinate])
    .refine(([x1, y1, x2, y2]) => x1 < x2 && y1 < y2, 'Expected an ordered, nonempty xyxy box')
    .optional(),
  dx: offset.optional(),
  dy: offset.optional(),
  prompt: z.string().trim().min(1).max(MAX_PROMPT_LENGTH).optional(),
  target: z.string().trim().min(1).max(MAX_TARGET_LENGTH).optional(),
  tool: z.enum(AGENT_TOOLS),
}).strict()

const studioSchema = z.object({
  action: z.enum(['accept', 'reject', 'remember', 'search', 'similar', 'reference', 'banner', 'background', 'price', 'headline', 'size', 'variant', 'accent', 'remove', 'restore', 'relight', 'recolor', 'blur']),
  box: planStepSchema.shape.box,
  fields: z.object({
    accent: z.string().regex(/^(#[\da-f]{6})?$/).default(''),
    background: z.string().trim().max(36),
    headline: z.string().trim().max(36),
    price: z.string().trim().max(36),
    size: z.enum(CREATIVE_SIZES).default('1080x1080'),
    styles: z.array(z.uuid()).max(3).default([]),
  }).strict().optional(),
  label: z.string().trim().min(1).max(48).regex(/^[\p{L}\p{N} _'-]+$/u).default(''),
  source: z.string().max(32).default(''),
  target: z.string().trim().max(120).default(''),
  value: z.string().trim().max(120).default(''),
}).strict()

export type StudioCommand = z.infer<typeof studioSchema>

export const planResponseSchema = z.object({
  answer: z.string().trim().min(1).max(2000).optional(),
  clarification: z.string().trim().min(1).max(400).optional(),
  steps: z.array(planStepSchema).max(MAX_PLAN_STEPS),
  studio: studioSchema.optional(),
}).refine(({ answer, clarification, steps, studio }) => studio === undefined || (steps.length === 0 && answer === undefined && clarification === undefined)).refine(
  ({ answer, clarification, steps }) => (answer === undefined && clarification === undefined) || (steps.length === 0 && (answer === undefined || clarification === undefined)),
  'An answer or a clarification comes with an empty step list',
)

export const renderResponseSchema = z.object({
  image_base64: base64,
  mask_base64: base64.optional(),
  reason: z.string().optional(),
  verified: z.boolean(),
})

export type PlanResponse = z.infer<typeof planResponseSchema>
