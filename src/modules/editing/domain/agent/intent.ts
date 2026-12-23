const generationIntent = /(добав|нарису|дорису|сгенер|генер|созда|замен|помен|встав|постав|преврат|вместо|\badd\b|generat|replac|draw|insert|creat|turn .+ into)/i
const unlockIntent = /(разблок|откреп|сними\s+(блокир|защит|замок|закреп)|сним(и|ите)\s+с\s|сними\s+фиксац|сними\s+запрет|можно\s+(трогать|менять)|unlock|unfreeze|release)/i
const undoIntent = /(отмен|верни|вернуть|откат|назад|как было|undo|revert)/i

export function hasGenerationIntent(text: string): boolean {
  return generationIntent.test(text)
}

export function hasUnlockIntent(text: string): boolean {
  return unlockIntent.test(text)
}

export function hasUndoIntent(text: string): boolean {
  return undoIntent.test(text)
}
