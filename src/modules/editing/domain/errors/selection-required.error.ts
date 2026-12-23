export class SelectionRequiredError extends Error {
  public constructor() {
    super('Select an object on the current revision first')
    this.name = 'SelectionRequiredError'
  }
}
