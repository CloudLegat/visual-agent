export class InvalidOwnerError extends Error {
  public constructor() {
    super('Owner ID must look like telegram:<id> or local:<name>')
    this.name = 'InvalidOwnerError'
  }
}
