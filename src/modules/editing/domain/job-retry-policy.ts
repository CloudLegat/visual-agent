export type RetryDecision = { delayMs: number, kind: 'retry' } | { kind: 'fail' }

const BACKOFF_MS = [5_000, 15_000, 45_000, 120_000]

export class JobRetryPolicy {
  public constructor(private readonly maxAttempts: number) {}

  public afterFailure(attempts: number): RetryDecision {
    if (attempts >= this.maxAttempts) return { kind: 'fail' }
    const delayMs = BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length) - 1] ?? BACKOFF_MS[0] ?? 0

    return { delayMs, kind: 'retry' }
  }
}
