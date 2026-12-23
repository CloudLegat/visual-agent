import type { MicroserviceOptions } from '@nestjs/microservices'

export interface MicroserviceConfig {
  name: string
  options: MicroserviceOptions
}
