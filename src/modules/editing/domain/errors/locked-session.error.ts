export class LockedSessionError extends Error {
  public constructor(public readonly labels: readonly string[]) {
    super('The session has locked objects that this edit does not respect')
    this.name = 'LockedSessionError'
  }
}
