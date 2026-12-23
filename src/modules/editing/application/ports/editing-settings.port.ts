export const EDITING_SETTINGS_PORT = Symbol('EDITING_SETTINGS_PORT')

export interface EditingSettingsPort {
  readonly agentLeaseMs: number
  readonly jobLeaseMs: number
  readonly jobMaxAttempts: number
  readonly stuckJobMs: number
}
