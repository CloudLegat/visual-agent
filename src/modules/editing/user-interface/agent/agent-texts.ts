import { lockedUndoReply, UNDONE_REPLY } from '@/modules/editing/application/agent/agent-reply'
import { InvalidInstructionError } from '@/modules/editing/application/errors/invalid-instruction.error'
import { JobInProgressError } from '@/modules/editing/application/errors/job-in-progress.error'
import { LockedSessionError } from '@/modules/editing/application/errors/locked-session.error'
import { LockedUndoError } from '@/modules/editing/application/errors/locked-undo.error'
import { NothingToUndoError } from '@/modules/editing/application/errors/nothing-to-undo.error'
import { SessionNotFoundError } from '@/modules/editing/application/errors/session-not-found.error'
import { StaleRevisionError } from '@/modules/editing/application/errors/stale-revision.error'
import { ImageTooLargeError } from '@/modules/editing/domain/errors/image-too-large.error'
import { UnsupportedImageError } from '@/modules/editing/domain/errors/unsupported-image.error'

export const LOCKED_BUTTONS = '🔒 На картинке есть закреплённые объекты, а кнопки «Удалить» и «Сдвинуть» защиту не учитывают. Напишите словами, что сделать, или сначала «разблокируй всё».'

export const agentTexts = {
  busy: '⏳ Подождите: предыдущее действие ещё выполняется.',
  stale: 'Пока я работал, картинка изменилась, поэтому этот результат я не применил. Повторите просьбу, если она ещё актуальна.',
  unavailable: '⚠️ Обработка сейчас недоступна. Попробуйте ещё раз чуть позже.',
  undone: UNDONE_REPLY,
  working: '⏳ Понял, работаю над этим…',
} as const

const errors: [new (...args: never[]) => Error, string][] = [
  [InvalidInstructionError, 'Напишите, что изменить на картинке, одним сообщением до 1600 символов.'],
  [JobInProgressError, agentTexts.busy],
  [LockedSessionError, LOCKED_BUTTONS],
  [NothingToUndoError, 'Отменять больше нечего — это исходное фото.'],
  [SessionNotFoundError, 'Не нашёл это изображение. Пришлите фото заново.'],
  [StaleRevisionError, 'Эта команда относится к старой версии картинки.'],
  [ImageTooLargeError, 'Файл слишком большой. Пришлите изображение до 15 МБ.'],
  [UnsupportedImageError, 'Это не похоже на изображение. Пришлите JPG или PNG.'],
]

export function agentErrorText(error: Error): string {
  if (error instanceof LockedUndoError) return lockedUndoReply(error.labels)

  return errors.find(([type]) => error instanceof type)?.[1] ?? agentTexts.unavailable
}

export function locksText(labels: readonly string[]): string {
  return labels.length === 0 ? 'Закреплённых объектов нет.' : `🔒 Закреплено: ${labels.map((label) => `«${label}»`).join(', ')}.`
}
