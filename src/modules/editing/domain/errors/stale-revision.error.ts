export class StaleRevisionError extends Error {
  public constructor(public readonly expected: number, public readonly current: number) {
    super(`Revision ${String(expected)} is stale; the current revision is ${String(current)}`)
    this.name = 'StaleRevisionError'
  }
}
