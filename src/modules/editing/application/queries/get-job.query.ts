export class GetJobQuery {
  public constructor(public readonly ownerId: string, public readonly jobId: string) {}
}
