import type { PlanViolation } from '@/modules/editing/domain/agent/plan-policy'
import type { PlanStep } from '@/modules/editing/domain/agent/plan-step'
import type { RenderFault } from '@/modules/editing/domain/agent/render-check'

export type TurnRefusal = PlanViolation | RenderFault | 'asset_missing' | 'example_missing' | 'invalid_output' | 'library_not_found' | 'nothing_to_undo' | 'plan_invalid' | 'timeout' | 'unclear' | 'undo_locked' | 'unsupported_image'

export interface ExecutedStep {
  step: PlanStep
  unlocked?: number
}

const KEEP = ' Оставил предыдущую версию.'
const LOCKED_UNDO = 'Отмена вернула бы картинку, на которой закреплённые объекты стоят в другом месте, и защита перестала бы совпадать с ними. Сначала снимите защиту («разблокируй всё»), потом отмените.'

export const UNDONE_REPLY = '↩️ Вернул предыдущую версию.'

export function lockedUndoReply(labels: readonly string[]): string {
  const quotedLabels = labels.map((label) => `«${label}»`).join(', ')

  return `⚠️ Отмена вернула бы картинку, на которой ${quotedLabels} стоит в другом месте, и защита перестала бы совпадать с объектом. Сначала напишите «разблокируй ${labels[0] ?? 'всё'}», потом «отмени».`
}

export function unlockedReply({ labels, target }: { labels: readonly string[], target: string | null }): string {
  if (labels.length > 0) return `🔓 Снял защиту: ${labels.map((label) => `«${label}»`).join(', ')}.`

  return target === null ? 'Закреплённых объектов нет.' : `«${target}» и так не был закреплён.`
}

const quoted = (text: string | undefined): string => `«${text ?? 'объект'}»`

function way(delta: number | undefined, [negative, positive]: [string, string]): string[] {
  if (delta === undefined || delta === 0) return []

  return [delta > 0 ? positive : negative]
}

function direction({ dx, dy }: PlanStep): string {
  return [...way(dx, ['влево', 'вправо']), ...way(dy, ['вверх', 'вниз'])].join(' и ')
}

function unlockPhrase({ step, unlocked = 0 }: ExecutedStep): string {
  return unlocked === 0 ? `${quoted(step.target)} и так не был закреплён` : `снял защиту с ${quoted(step.target)}`
}

const phrases: Record<PlanStep['tool'], (executed: ExecutedStep) => string> = {
  generate: () => 'создал новое изображение по вашему описанию',
  inspect: () => 'посмотрел на картинку, ничего не меняя',
  lock: ({ step }) => `закрепил ${quoted(step.target)} — не трону, пока не попросите снять защиту`,
  move: ({ step }) => `сдвинул ${quoted(step.target)} ${direction(step)}`,
  remove: ({ step }) => `убрал ${quoted(step.target)}`,
  replace: ({ step }) => `заменил ${quoted(step.target)} по вашему описанию`,
  undo: () => 'вернул предыдущую версию',
  unlock: unlockPhrase,
}

function joined(parts: string[]): string {
  if (parts.length < 2) return parts.join('')

  return `${parts.slice(0, -1).join(', ')} и ${parts.at(-1) ?? ''}`
}

export function doneReply(steps: readonly ExecutedStep[]): string {
  return `✅ Готово: ${joined(steps.map((executed) => phrases[executed.step.tool](executed)))}.`
}

const refusals: Record<TurnRefusal, (step: PlanStep | null) => string> = {
  asset_missing: () => 'Не нашёл логотип или пример стиля по этой ссылке.',
  collateral: () => 'Правка задела слишком много лишнего вокруг объекта.',
  empty: () => 'Не понял, что нужно изменить.',
  example_missing: () => 'Примера стиля с таким номером нет — проверьте номер.',
  generate_locked: () => 'Пока на картинке есть закреплённые объекты, новое изображение создавать нельзя. Сначала снимите защиту.',
  hidden_generation: () => 'Для этой просьбы понадобилось бы дорисовывать новое содержимое, а об этом вы не просили.',
  invalid_move: () => 'Не понял, куда и насколько сдвинуть.',
  invalid_output: () => 'Модель вернула некорректный результат.',
  library_not_found: () => 'Среди сохранённых объектов ничего подходящего не нашёл.',
  locked_changed: () => 'Правка задела закреплённую область, поэтому результат я не сохранил.',
  locked_target: (step) => `${quoted(step?.target)} закреплён. Если его нужно менять, сначала напишите «разблокируй ${step?.target ?? 'его'}».`,
  missing_prompt: () => 'Не понял, что именно нужно нарисовать.',
  missing_target: () => 'Не понял, с каким объектом работать.',
  no_change: () => 'Модель вернула картинку без заметных изменений.',
  nothing_to_undo: () => 'Отменять больше нечего — это исходное фото.',
  plan_invalid: () => 'Не смог составить надёжный план для этой просьбы. Попробуйте сформулировать проще, например: «убери кота».',
  runtime_rejected: (step) => step?.target === undefined ? 'Модель не смогла надёжно выполнить эту правку.' : `Не получилось надёжно найти или изменить ${quoted(step.target)}.`,
  size_mismatch: () => 'Модель вернула некорректный результат.',
  target_not_found: (step) => `Не нашёл ${quoted(step?.target)} на картинке.`,
  timeout: () => 'Обработка заняла слишком много времени.',
  too_many_steps: () => 'Слишком много действий за один раз. Давайте по шагам: не больше пяти за сообщение.',
  unclear: () => 'Так и не понял, что нужно сделать. Опишите одной фразой, что и как изменить.',
  undo_locked: () => LOCKED_UNDO,
  undo_mixed: () => 'Отмену лучше отправить отдельным сообщением: «отмени».',
  undo_not_requested: () => 'Не понял, что нужно изменить.',
  unexpected_change: () => 'Модель вернула некорректный результат.',
  unlock_not_requested: () => 'Не понял, что нужно изменить. Защиту с объектов снимаю только по прямой просьбе.',
  unsupported_image: () => 'Для правок текстом пришлите фото в формате JPG или PNG.',
}

export function refusalReply(refusal: TurnRefusal, step: PlanStep | null): string {
  return `⚠️ ${refusals[refusal](step)}${KEEP}`
}
