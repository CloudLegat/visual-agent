export class GetRevisionsQuery {
  public constructor(public readonly ownerId: string, public readonly sessionId: string) {}
}
