export class LockedUndoError extends Error {
  public constructor(public readonly labels: readonly string[]) {
    super('Undo would move locked objects away from their masks')
    this.name = 'LockedUndoError'
  }
}
