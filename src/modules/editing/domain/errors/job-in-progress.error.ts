export class JobInProgressError extends Error {
  public constructor(public readonly jobId: string) {
    super(`Job ${jobId} is still running for this session`)
    this.name = 'JobInProgressError'
  }
}
