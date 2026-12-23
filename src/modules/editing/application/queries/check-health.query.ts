export class CheckHealthQuery {
  public constructor(public readonly probeTimeoutMs = 3000) {}
}
