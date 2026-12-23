export class UnsupportedImageError extends Error {
  public constructor() {
    super('The file is not a JPEG, PNG, or WebP image')
    this.name = 'UnsupportedImageError'
  }
}
