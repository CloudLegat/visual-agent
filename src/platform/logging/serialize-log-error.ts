import { QueryFailedError } from 'typeorm'

export function serializeLogError(error: unknown, seen = new WeakSet<Error>()): unknown {
  if (error instanceof QueryFailedError) {
    return { code: Reflect.get(error.driverError, 'code') as unknown, message: 'Database query failed', name: error.name }
  }

  if (!(error instanceof Error)) return error
  if (seen.has(error)) return undefined
  seen.add(error)

  return {
    cause: serializeLogError(error.cause, seen),
    code: Reflect.get(error, 'code') as unknown,
    message: error.message,
    name: error.name,
    stack: error.stack,
  }
}
