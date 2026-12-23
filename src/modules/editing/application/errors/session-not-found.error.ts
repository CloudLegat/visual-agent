export class SessionNotFoundError extends Error {
  public constructor(sessionId: string) {
    super(`Edit session ${sessionId} does not exist for this owner`)
    this.name = 'SessionNotFoundError'
  }
}
