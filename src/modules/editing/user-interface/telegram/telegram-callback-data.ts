import type { EditRequest } from '@/modules/editing/application/commands/request-edit.command'

export type CallbackAction = { edit: EditRequest, kind: 'edit' } | { kind: 'undo' }

export interface CallbackData {
  action: CallbackAction
  revision: number
  sessionId: string
}

const actions: Record<string, CallbackAction> = {
  md: { edit: { direction: 'down', operation: 'move' }, kind: 'edit' },
  ml: { edit: { direction: 'left', operation: 'move' }, kind: 'edit' },
  mr: { edit: { direction: 'right', operation: 'move' }, kind: 'edit' },
  mu: { edit: { direction: 'up', operation: 'move' }, kind: 'edit' },
  rm: { edit: { operation: 'remove' }, kind: 'edit' },
  sg: { edit: { operation: 'segment' }, kind: 'edit' },
  un: { kind: 'undo' },
}

export type CallbackCode = 'md' | 'ml' | 'mr' | 'mu' | 'rm' | 'sg' | 'un'

const callbackPattern = /^([a-z]{2}):([\da-f-]{36}):(\d{1,9})$/

export function encodeCallback(code: CallbackCode, { revision, sessionId }: { revision: number, sessionId: string }): string {
  return `${code}:${sessionId}:${String(revision)}`
}

export function decodeCallback(data: string | undefined): CallbackData | undefined {
  const [, code, sessionId, revision] = callbackPattern.exec(data ?? '') ?? []
  const action = actions[code ?? '']
  if (action === undefined || sessionId === undefined) return undefined

  return { action, revision: Number(revision), sessionId }
}
