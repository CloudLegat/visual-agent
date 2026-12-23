import { isAllLabel, normalizeLabel } from './lock-label'

export type DirectCommand = { kind: 'planner' } | { kind: 'undo' } | { kind: 'unlock', target: string | null }

const filler = /(^|\s)(пожалуйста|плиз|please)(?=\s|$)/g
const undoPattern = /^(отмени(те)?|отменить|откати(те)?|верни(те)?|undo)(\s+(последнее|последний шаг|последнее действие|изменение|правку|как было|обратно|назад|it|that|last))*$/
const unlockPattern = /^(разблокируй(те)?|открепи(те)?|сними(те)?\s+(блокировку|защиту|закрепление)(\s+со?)?|unlock)(\s+(.+))?$/

function clean(text: string): string {
  return text.toLowerCase().replaceAll('ё', 'е').replaceAll(/[.!,;]+/g, ' ').replaceAll(filler, ' ').replaceAll(/\s+/g, ' ').trim()
}

function unlockTarget(raw: string | undefined): string | null {
  if (raw === undefined || isAllLabel(raw)) return null

  return normalizeLabel(raw)
}

export function parseDirect(text: string): DirectCommand {
  const cleaned = clean(text)
  if (undoPattern.test(cleaned)) return { kind: 'undo' }
  const unlock = unlockPattern.exec(cleaned)
  if (unlock === null) return { kind: 'planner' }

  return { kind: 'unlock', target: unlockTarget(unlock[7]) }
}
