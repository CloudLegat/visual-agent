import type { Result } from 'oxide.ts'

import type { MlRejectedError } from '@/modules/editing/application/errors/ml-rejected.error'
import type { MlUnavailableError } from '@/modules/editing/application/errors/ml-unavailable.error'
import type { EditOperation } from '@/modules/editing/domain/edit-session'

export const ML_EDIT_PORT = Symbol('ML_EDIT_PORT')

export interface MlEditRequest {
  dx: number | null
  dy: number | null
  image: Buffer
  mask: Buffer | null
  operation: EditOperation
}

export interface MlEditOutput {
  image: Buffer
  mask: Buffer
}

export type MlEditError = MlRejectedError | MlUnavailableError

export interface MlEditPort {
  edit(request: MlEditRequest): Promise<Result<MlEditOutput, MlEditError>>
}
