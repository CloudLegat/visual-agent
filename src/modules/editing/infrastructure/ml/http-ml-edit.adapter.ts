import { Inject, Injectable } from '@nestjs/common'
import { Err, Ok, type Result } from 'oxide.ts'
import { z } from 'zod'

import type { EditingMetricsPort, MlOutcome } from '@/modules/editing/application/ports/editing-metrics.port'
import type { MlEditError, MlEditOutput, MlEditPort, MlEditRequest } from '@/modules/editing/application/ports/ml-edit.port'

import { MlRejectedError, type MlRejectionReason } from '@/modules/editing/application/errors/ml-rejected.error'
import { MlUnavailableError } from '@/modules/editing/application/errors/ml-unavailable.error'
import { EDITING_METRICS_PORT } from '@/modules/editing/application/ports/editing-metrics.port'
import { MlConfig } from '@/modules/editing/infrastructure/configs/ml.config'

const base64 = z.string().min(1).regex(/^[A-Za-z\d+/]+={0,2}$/)
const responseSchema = z.object({ image_base64: base64, mask_base64: base64 })
const errorSchema = z.object({ detail: z.string() })

const rejectionPatterns: [RegExp, MlRejectionReason][] = [
  [/salient object/i, 'no_object'],
  [/clip the object/i, 'move_clips'],
  [/touches the frame/i, 'touches_frame'],
  [/no background/i, 'no_background'],
  [/nonempty foreground mask/i, 'no_object'],
]

function rejectionReason(status: number, detail: string): MlRejectionReason {
  if (status === 413) return 'too_large'
  const match = rejectionPatterns.find(([pattern]) => pattern.test(detail))

  return match?.[1] ?? (status === 422 ? 'invalid_image' : 'rejected')
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function outcomeOf(result: Result<MlEditOutput, MlEditError>): MlOutcome {
  if (result.isOk()) return 'ok'

  return result.unwrapErr() instanceof MlRejectedError ? 'rejected' : 'unavailable'
}

function isTransient(status: number): boolean {
  return status >= 500 || status === 408 || status === 429
}

async function readDetail(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => ({}))

  return errorSchema.safeParse(body).data?.detail ?? response.statusText
}

function requestBody(request: MlEditRequest): string {
  return JSON.stringify({
    image_base64: request.image.toString('base64'),
    operation: request.operation,
    ...(request.mask === null ? {} : { mask_base64: request.mask.toString('base64') }),
    ...(request.dx === null ? {} : { dx: request.dx }),
    ...(request.dy === null ? {} : { dy: request.dy }),
  })
}

@Injectable()
export class HttpMlEditAdapter implements MlEditPort {
  public constructor(
    private readonly config: MlConfig,
    @Inject(EDITING_METRICS_PORT) private readonly metrics: EditingMetricsPort,
  ) {}

  public async edit(request: MlEditRequest): Promise<Result<MlEditOutput, MlEditError>> {
    const finish = this.metrics.startMlTimer()
    const result = await this.call(request)
    finish(outcomeOf(result))

    return result
  }

  private async call(request: MlEditRequest): Promise<Result<MlEditOutput, MlEditError>> {
    const response = await fetch(`${this.config.baseUrl}/v1/edit`, {
      body: requestBody(request),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
      signal: AbortSignal.timeout(this.config.timeoutMs),
    }).catch((error: unknown) => new MlUnavailableError('unreachable', error instanceof Error ? error.message : String(error)))
    if (response instanceof MlUnavailableError) return Err(response)
    if (!response.ok) return Err(await this.failure(response))

    return this.parse(response)
  }

  private async failure(response: Response): Promise<MlEditError> {
    const detail = await readDetail(response)
    if (isTransient(response.status)) return new MlUnavailableError(`http_${String(response.status)}`, detail)

    return new MlRejectedError(rejectionReason(response.status, detail), detail)
  }

  private async parse(response: Response): Promise<Result<MlEditOutput, MlEditError>> {
    const text = await response.text().catch((error: unknown) => new MlUnavailableError('body_transport', error instanceof Error ? error.message : String(error)))
    if (text instanceof MlUnavailableError) return Err(text)
    const parsed = responseSchema.safeParse(parseJson(text))
    if (!parsed.success) return Err(new MlRejectedError('invalid_output', 'The ML response does not match the contract'))

    return Ok({ image: Buffer.from(parsed.data.image_base64, 'base64'), mask: Buffer.from(parsed.data.mask_base64, 'base64') })
  }
}
