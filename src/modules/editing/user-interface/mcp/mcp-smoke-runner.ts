import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'

import { keepsImage, type ScriptedTurn, ScriptJudge } from '@/modules/editing/user-interface/agent/dialogue-script'

export interface McpSmokeOptions {
  env: Record<string, string>
  image: string
  script: readonly ScriptedTurn[]
  out: string
  requestTimeoutMs: number
  server: { args: string[], command: string }
}

interface McpTurn {
  ms: number
  image: string | null
  sessionId: string
  kind: string
  locks: string[]
  revision: number | null
  say: string
  sha256: string | null
  text: string
  tool: string
}

export interface McpSmokeReport {
  checks: Record<string, boolean>
  problems: string[]
  sessionId: string
  tools: string[]
  turns: McpTurn[]
}

const contentSchema = z.array(z.union([
  z.object({ text: z.string(), type: z.literal('text') }),
  z.object({ data: z.string(), mimeType: z.string(), type: z.literal('image') }),
  z.object({ type: z.string() }),
]))
const structuredSchema = z.object({ kind: z.string(), locks: z.array(z.string()), revision: z.number().nullable(), session_id: z.string() })
const EXPECTED_TOOLS = ['edit_image', 'open_image', 'show_image', 'undo']

function textOf(content: z.infer<typeof contentSchema>): string {
  return content.flatMap((item) => 'text' in item ? [item.text] : []).join('\n')
}

function imageOf(content: z.infer<typeof contentSchema>): Buffer | null {
  const image = content.find((item) => 'data' in item)

  return image !== undefined && 'data' in image ? Buffer.from(image.data, 'base64') : null
}

class McpSmoke {
  public readonly turns: McpTurn[] = []

  public constructor(private readonly client: Client, private readonly options: McpSmokeOptions) {}

  public async call(tool: string, { args, say }: { args: Record<string, unknown>, say: string }): Promise<{ image: Buffer | null, turn: McpTurn }> {
    const started = Date.now()
    const response = await this.client.callTool({ arguments: args, name: tool }, undefined, { timeout: this.options.requestTimeoutMs })
    const ms = Date.now() - started
    const content = contentSchema.parse(response.content)
    const structured = structuredSchema.parse(response.structuredContent)
    const image = imageOf(content)
    const file = image === null ? null : `${String(this.turns.length + 1).padStart(2, '0')}-${tool}-${structured.kind}.png`
    if (image !== null && file !== null) await writeFile(path.join(this.options.out, file), image)
    const turn = {
      image: file, kind: structured.kind, locks: structured.locks, ms, revision: structured.revision, say, sessionId: structured.session_id,
      sha256: image === null ? null : createHash('sha256').update(image).digest('hex'), text: textOf(content), tool,
    }
    this.turns.push(turn)

    return { image, turn }
  }
}

async function playTurn(smoke: McpSmoke, { judge, sessionId, turn }: { judge: ScriptJudge, sessionId: string, turn: ScriptedTurn }): Promise<string[]> {
  const { image, turn: observed } = await smoke.call('edit_image', { args: { instruction: turn.text, session_id: sessionId }, say: turn.text })
  const problems = judge.judge(turn, { image, kind: observed.kind, locks: observed.locks, text: observed.text })
  if (!keepsImage(turn.expect)) return problems
  const shown = await smoke.call('show_image', { args: { session_id: sessionId }, say: '[show]' })

  return shown.image !== null && judge.sameAsCurrent(shown.image) ? problems : [...problems, 'the last good image is no longer the current one']
}


export async function runMcpSmoke(options: McpSmokeOptions): Promise<McpSmokeReport> {
  await mkdir(options.out, { recursive: true })
  const client = new Client({ name: 'visual-agent-smoke', version: '0.2.0' })
  await client.connect(new StdioClientTransport({ ...options.server, env: options.env, stderr: 'inherit' }))
  try {
    const tools = (await client.listTools()).tools.map(({ name }) => name).sort()
    const smoke = new McpSmoke(client, options)
    const opened = await smoke.call('open_image', { args: { path: options.image }, say: `[open ${options.image}]` })
    const { sessionId } = opened.turn
    if (opened.image === null) throw new Error('open_image returned no image')
    const judge = new ScriptJudge(opened.image)
    const checks: Record<string, boolean> = { toolsExposed: EXPECTED_TOOLS.every((tool) => tools.includes(tool)) }
    const problems: string[] = []
    for (const [index, turn] of options.script.entries()) {
      const label = `turn-${String(index + 1).padStart(2, '0')}-${turn.expect}`
      const found = await playTurn(smoke, { judge, sessionId, turn })
      checks[label] = found.length === 0
      problems.push(...found.map((problem) => `${label} «${turn.text}»: ${problem}`))
    }

    const report = { checks, problems, sessionId, tools, turns: smoke.turns }
    await writeFile(path.join(options.out, 'transcript.json'), JSON.stringify(report, null, 2))

    return report
  } finally {
    await client.close()
  }
}
