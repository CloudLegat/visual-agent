import type { SessionView } from '@/modules/editing/application/ports/session-read.port'
import type { EditOperation } from '@/modules/editing/domain/edit-session'
import type { InlineKeyboard } from '@/modules/editing/infrastructure/telegram/telegram-update.dto'

import { lockedUndoReply } from '@/modules/editing/application/agent/agent-reply'
import { InvalidMoveError } from '@/modules/editing/application/errors/invalid-move.error'
import { JobInProgressError } from '@/modules/editing/application/errors/job-in-progress.error'
import { LockedSessionError } from '@/modules/editing/application/errors/locked-session.error'
import { LockedUndoError } from '@/modules/editing/application/errors/locked-undo.error'
import { NothingToUndoError } from '@/modules/editing/application/errors/nothing-to-undo.error'
import { SelectionRequiredError } from '@/modules/editing/application/errors/selection-required.error'
import { SessionNotFoundError } from '@/modules/editing/application/errors/session-not-found.error'
import { StaleRevisionError } from '@/modules/editing/application/errors/stale-revision.error'
import { LOCKED_BUTTONS } from '@/modules/editing/user-interface/agent/agent-texts'

import { type CallbackCode, encodeCallback } from './telegram-callback-data'

export const texts = {
  busy: '⏳ Подождите: предыдущее действие ещё выполняется.',
  downloadFailed: '⚠️ Не получилось получить файл из Telegram. Отправьте его ещё раз.',
  notImage: 'Это не похоже на изображение. Пришлите фото или файл JPG, PNG или WebP.',
  received: '📥 Фото получено. Ищу главный объект…',
  staleResult: 'Результат уже не актуален: картинка изменилась. Пользуйтесь кнопками под последним изображением.',
  tooLarge: 'Файл слишком большой. Пришлите изображение до 15 МБ.',
  undone: '↩️ Вернул предыдущую версию.',
  unknownButton: 'Кнопка не распознана. Пришлите фото заново.',
  welcome: [
    '👋 Пришлите фото или картинку файлом — я найду главный объект и подсвечу его.',
    'Потом объект можно удалить или сдвинуть, а фон восстановится сам. Любое действие можно отменить.',
    'Можно и просто написать, что сделать: «убери кота», «сдвинь чашку влево», «закрепи вазу», «отмени».',
  ].join('\n'),
} as const

export const progress: Record<EditOperation, string> = {
  agent: '⏳ Понял, работаю над этим…',
  move: '↔️ Сдвигаю объект и восстанавливаю фон…',
  remove: '🧽 Удаляю объект и восстанавливаю фон…',
  segment: '🔎 Ищу главный объект…',
}

export const done: Record<EditOperation, string> = {
  agent: '✅ Готово.',
  move: '✅ Объект сдвинут, фон восстановлен. Можно двигать дальше, удалить или отменить.',
  remove: '✅ Объект удалён, фон восстановлен.',
  segment: '✅ Главный объект выделен зелёным. Что сделать?',
}

const failures: Record<string, string> = {
  invalid_image: 'Не получилось обработать это изображение. Попробуйте другое фото.',
  locked: LOCKED_BUTTONS,
  move_clips: 'Так сдвинуть нельзя: объект выйдет за край кадра. Попробуйте другое направление.',
  no_background: 'Объект занимает почти всё фото — фон восстановить не из чего.',
  no_object: '😕 Не нашёл на фото главный объект. Попробуйте другое фото.',
  too_large: 'Изображение слишком большое для обработки.',
  touches_frame: 'Объект касается края кадра, поэтому его нельзя сдвинуть целиком. Его можно удалить.',
}

export function failureText(code: string | null): string {
  return failures[code ?? ''] ?? '⚠️ Обработка сейчас недоступна. Попробуйте ещё раз чуть позже.'
}

const commandErrors: [new (...args: never[]) => Error, string][] = [
  [StaleRevisionError, 'Эта кнопка от старой версии картинки. Пользуйтесь кнопками под последним изображением.'],
  [JobInProgressError, texts.busy],
  [SelectionRequiredError, 'Сначала выделите объект.'],
  [NothingToUndoError, 'Отменять больше нечего — это исходное фото.'],
  [SessionNotFoundError, 'Не нашёл это изображение. Пришлите фото заново.'],
  [InvalidMoveError, 'Такой сдвиг невозможен.'],
  [LockedSessionError, LOCKED_BUTTONS],
]

export function commandErrorText(error: Error): string {
  if (error instanceof LockedUndoError) return lockedUndoReply(error.labels)

  return commandErrors.find(([type]) => error instanceof type)?.[1] ?? failureText(null)
}

function buttons(view: SessionView, specs: [string, CallbackCode][]): InlineKeyboard[number] {
  return specs.map(([text, code]) => ({ callback_data: encodeCallback(code, { revision: view.headRevision, sessionId: view.id }), text }))
}

export function sessionKeyboard(view: SessionView): InlineKeyboard {
  const undo = view.canUndo ? [buttons(view, [['↩️ Отменить', 'un']])] : []
  if (view.locks.length > 0) return undo
  if (view.selection === null) return [buttons(view, [['🎯 Выделить объект', 'sg']]), ...undo]

  return [
    buttons(view, [['🗑 Удалить объект', 'rm']]),
    buttons(view, [['⬅️', 'ml'], ['⬆️', 'mu'], ['⬇️', 'md'], ['➡️', 'mr']]),
    ...undo,
  ]
}
