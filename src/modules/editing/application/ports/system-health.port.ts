export const SYSTEM_HEALTH_PORT = Symbol('SYSTEM_HEALTH_PORT')

export type HealthReport = Record<'database' | 'ml' | 'rabbitmq', boolean>

export interface SystemHealthPort {
  check(probeTimeoutMs: number): Promise<HealthReport>
}
