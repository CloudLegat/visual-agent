import { Err, Ok, type Result } from 'oxide.ts'

import type { MlEditError, MlEditOutput, MlEditPort, MlEditRequest } from '@/modules/editing/application/ports/ml-edit.port'

import { solidPng } from './png'

export class FakeMlEdit implements MlEditPort {
  public readonly requests: MlEditRequest[] = []
  public failure: MlEditError | undefined
  public output: MlEditOutput = {
    image: solidPng({ height: 2, rgb: [0, 255, 0], width: 2 }),
    mask: solidPng({ height: 2, rgb: [255, 255, 255], width: 2 }),
  }

  public edit(request: MlEditRequest): Promise<Result<MlEditOutput, MlEditError>> {
    this.requests.push(request)

    return Promise.resolve(this.failure === undefined ? Ok(this.output) : Err(this.failure))
  }
}
