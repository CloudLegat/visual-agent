export class ImageTooLargeError extends Error {
  public constructor(public readonly limit: string) {
    super(`The image exceeds the ${limit} limit`)
    this.name = 'ImageTooLargeError'
  }
}
