export class SubmitInstructionCommand {
  public constructor(
    public readonly request: {
      expectedRevision?: number | undefined
      idempotencyKey: string
      ownerId: string
      sessionId: string
      text: string
    },
  ) {}
}
