export class MlUnavailableError extends Error {
  public constructor(public readonly code: string, detail: string) {
    super(`ML service unavailable (${code}): ${detail}`)
    this.name = 'MlUnavailableError'
  }
}
