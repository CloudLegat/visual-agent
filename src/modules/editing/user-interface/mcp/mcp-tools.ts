import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

import { randomUUID } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'

import { z } from 'zod'

import type { AgentDialogue, DialogueReply } from '@/modules/editing/user-interface/agent/agent-dialogue'

import { MAX_TEXT_LENGTH } from '@/modules/editing/domain/agent/plan-step'
import { MAX_IMAGE_BYTES } from '@/modules/editing/domain/image-format'

const sessionId = z.uuid().describe('Session id returned by open_image')
const instruction = z.string().trim().min(1).max(MAX_TEXT_LENGTH)

function text(value: string, isError = false): CallToolResult {
  return { content: [{ text: value, type: 'text' }], isError }
}

function result(reply: DialogueReply, session: string): CallToolResult {
  const image = reply.image === null ? [] : [{ data: reply.image.bytes.toString('base64'), mimeType: reply.image.mime, type: 'image' as const }]
  const locks = reply.locks.length === 0 ? '' : `\nЗакреплено: ${reply.locks.join(', ')}`

  return {
    content: [{ text: `${reply.text}${locks}`, type: 'text' }, ...image],
    isError: reply.kind === 'error',
    structuredContent: { kind: reply.kind, locks: reply.locks, revision: reply.image?.revision ?? null, session_id: session },
  }
}

async function readInside(root: string, relative: string): Promise<Buffer | null> {
  const base = await realpath(root)
  const target = await realpath(path.resolve(base, relative)).catch(() => null)
  if (target === null || !target.startsWith(`${base}${path.sep}`)) return null
  const bytes = await readFile(target)

  return bytes.byteLength > MAX_IMAGE_BYTES ? null : bytes
}

async function imageInput(root: string, args: { image_base64?: string | undefined, path?: string | undefined }): Promise<Buffer | null> {
  if (args.image_base64 !== undefined) return Buffer.from(args.image_base64, 'base64')

  return args.path === undefined ? null : readInside(root, args.path)
}

interface OpenArgs {
  image_base64?: string | undefined
  instruction?: string | undefined
  path?: string | undefined
}

async function openImage(args: OpenArgs, { dialogue, imageRoot }: { dialogue: AgentDialogue, imageRoot: string }): Promise<CallToolResult> {
  const image = await imageInput(imageRoot, args)
  if (image === null) return text('Не нашёл изображение. Укажите путь внутри папки с изображениями или передайте image_base64.', true)
  const opened = await dialogue.open({ idempotencyKey: `mcp:${randomUUID()}`, image, instruction: args.instruction })
  if (opened.isErr()) return text('Это не похоже на изображение JPG или PNG до 15 МБ.', true)
  const { reply, sessionId: id } = opened.unwrap()
  const opening = `Изображение открыто (session_id: ${id}).`
  const current = reply ?? { ...await dialogue.current(id) ?? { image: null, kind: 'applied' as const, locks: [] }, text: '' }

  return result({ ...current, text: `${opening}\n${current.text}`.trim() }, id)
}

export function registerAgentTools(server: McpServer, { dialogue, imageRoot }: { dialogue: AgentDialogue, imageRoot: string }): void {
  server.registerTool('open_image', {
    description: 'Open a JPG or PNG photo for editing. Give a path relative to the image folder or base64 bytes, and optionally a first instruction in natural language.',
    inputSchema: { image_base64: z.string().max(21_000_000).optional(), instruction: instruction.optional(), path: z.string().min(1).max(512).optional() },
  }, async (args) => openImage(args, { dialogue, imageRoot }))

  server.registerTool('edit_image', {
    description: 'Ask for an edit in natural Russian or English: move, remove, replace or add objects, lock or unlock objects, undo, or ask about the picture. Returns the reply and the current image.',
    inputSchema: { instruction, session_id: sessionId },
  }, async (args) => result(await dialogue.say({ idempotencyKey: `mcp:${randomUUID()}`, sessionId: args.session_id, text: args.instruction }), args.session_id))

  server.registerTool('undo', {
    description: 'Return the image to its previous version. Locks stay as they are.',
    inputSchema: { session_id: sessionId },
  }, async (args) => result(await dialogue.undo(args.session_id), args.session_id))

  server.registerTool('show_image', {
    description: 'Show the current image and the locked objects.',
    inputSchema: { session_id: sessionId },
  }, async (args) => {
    const reply = await dialogue.current(args.session_id)

    return reply === null ? text('Не нашёл это изображение.', true) : result(reply, args.session_id)
  })
}
