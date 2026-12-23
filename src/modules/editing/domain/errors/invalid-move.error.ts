export class InvalidMoveError extends Error {
  public constructor() {
    super('A move needs integer dx and dy within 1024 pixels, not both zero')
    this.name = 'InvalidMoveError'
  }
}
