export class UndoRevisionCommand {
  public constructor(
    public readonly request: { expectedRevision?: number | undefined, ownerId: string, sessionId: string },
  ) {}
}
