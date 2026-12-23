export type MlRejectionReason = 'invalid_image' | 'invalid_output' | 'move_clips' | 'no_background' | 'no_object' | 'rejected' | 'timeout' | 'too_large' | 'touches_frame'

export class MlRejectedError extends Error {
  public constructor(public readonly reason: MlRejectionReason, detail: string) {
    super(`ML service rejected the edit (${reason}): ${detail}`)
    this.name = 'MlRejectedError'
  }
}
