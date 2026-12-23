export const AGENT_SETTINGS_PORT = Symbol('AGENT_SETTINGS_PORT')

export interface AgentSettingsPort {
  readonly planTimeoutMs: number
  readonly renderTimeoutMs: number
  readonly turnBudgetMs: number
}
