export class InvalidInstructionError extends Error {
  public constructor() {
    super('The instruction is empty or too long')
    this.name = 'InvalidInstructionError'
  }
}
