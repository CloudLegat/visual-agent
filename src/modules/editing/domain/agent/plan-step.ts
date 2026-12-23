export const AGENT_TOOLS = ['move', 'remove', 'replace', 'generate', 'lock', 'unlock', 'undo', 'inspect'] as const

export type AgentTool = typeof AGENT_TOOLS[number]

export type Box = readonly [number, number, number, number]

export interface PlanStep {
  box?: Box | undefined
  dx?: number | undefined
  dy?: number | undefined
  prompt?: string | undefined
  target?: string | undefined
  tool: AgentTool
}

export const MAX_PLAN_STEPS = 5
export const MAX_TARGET_LENGTH = 180
export const MAX_PROMPT_LENGTH = 480
export const MAX_TEXT_LENGTH = 1600
export const BOX_SCALE = 1000

export const TARGETED_TOOLS: ReadonlySet<AgentTool> = new Set(['lock', 'move', 'remove', 'replace'])
export const MUTATING_TOOLS: ReadonlySet<AgentTool> = new Set(['generate', 'move', 'remove', 'replace'])
