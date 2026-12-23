export class NothingToUndoError extends Error {
  public constructor() {
    super('The current revision is the original upload')
    this.name = 'NothingToUndoError'
  }
}
