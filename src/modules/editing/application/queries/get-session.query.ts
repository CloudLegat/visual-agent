export class GetSessionQuery {
  public constructor(public readonly ownerId: string, public readonly sessionId: string) {}
}
