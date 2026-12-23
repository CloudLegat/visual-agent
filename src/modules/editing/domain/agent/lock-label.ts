const ALL_LABELS = /^(все|всё|всех|всего|всё подряд|все объекты|всех объектов|all|everything)$/

function words(label: string): string[] {
  return label.toLowerCase().replaceAll('ё', 'е').split(/[^\p{L}\d]+/u).filter((word) => word.length >= 3)
}

function stem(word: string): string {
  return word.slice(0, Math.max(3, word.length - 2))
}

function wordsMatch(left: string, right: string): boolean {
  return left.startsWith(stem(right)) || right.startsWith(stem(left))
}

export function normalizeLabel(label: string): string {
  return label.trim().replaceAll(/\s+/g, ' ').slice(0, 180)
}

export function isAllLabel(label: string): boolean {
  return ALL_LABELS.test(label.trim().toLowerCase())
}

export function labelsMatch(left: string, right: string): boolean {
  const rightWords = words(right)

  return words(left).some((word) => rightWords.some((other) => wordsMatch(word, other)))
}
