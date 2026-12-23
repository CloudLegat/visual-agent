import type { JobOutcome } from '@/modules/editing/application/ports/editing-metrics.port'
import type { JobUnitOfWork } from '@/modules/editing/application/ports/editing-store.port'
import type { MlEditError } from '@/modules/editing/application/ports/ml-edit.port'

import { MlRejectedError } from '@/modules/editing/application/errors/ml-rejected.error'
import { JobRetryPolicy } from '@/modules/editing/domain/job-retry-policy'

export async function recordJobFailure(uow: JobUnitOfWork, { error, maxAttempts }: { error: MlEditError, maxAttempts: number }): Promise<JobOutcome> {
  const failure = { code: error instanceof MlRejectedError ? error.reason : error.code, message: error.message }
  const decision = error instanceof MlRejectedError ? { kind: 'fail' as const } : new JobRetryPolicy(maxAttempts).afterFailure(uow.job.attempts)
  if (decision.kind === 'fail') {
    await uow.fail(failure)

    return 'failed'
  }

  await uow.retry({ delayMs: decision.delayMs, failure })

  return 'retry'
}
