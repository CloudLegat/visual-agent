export interface DemoStep {
  checks?: Record<string, boolean>
  error?: string
  errorCode?: string | null
  files: Record<string, string>
  headRevision: number
  jobId?: string
  ms: number
  name: string
  status: string
}

export function demoFailures(steps: readonly DemoStep[]): string[] {
  return steps.flatMap(({ checks = {}, name, status }) => [
    ...status === 'succeeded' ? [] : [`${name}: ${status}`],
    ...Object.entries(checks).filter(([, passed]) => !passed).map(([check]) => `${name}: ${check}`),
  ])
}
