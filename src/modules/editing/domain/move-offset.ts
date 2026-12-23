import { Err, Ok, type Result } from 'oxide.ts'

import { InvalidMoveError } from './errors/invalid-move.error'

export type MoveDirection = 'down' | 'left' | 'right' | 'up'

const MOVE_LIMIT_PX = 1024
const STEP_RATIO = 0.1

const directionSigns: Record<MoveDirection, { horizontal: number, vertical: number }> = {
  down: { horizontal: 0, vertical: 1 },
  left: { horizontal: -1, vertical: 0 },
  right: { horizontal: 1, vertical: 0 },
  up: { horizontal: 0, vertical: -1 },
}

function isBounded(value: number): boolean {
  return Number.isInteger(value) && Math.abs(value) <= MOVE_LIMIT_PX
}

export class MoveOffset {
  private constructor(public readonly dx: number, public readonly dy: number) {}

  public static create({ dx, dy }: { dx: number, dy: number }): Result<MoveOffset, InvalidMoveError> {
    if (!isBounded(dx) || !isBounded(dy) || (dx === 0 && dy === 0)) return Err(new InvalidMoveError())

    return Ok(new MoveOffset(dx, dy))
  }

  public static step(direction: MoveDirection, frame: { height: number, width: number }): MoveOffset {
    const sign = directionSigns[direction]
    const length = (side: number): number => Math.min(MOVE_LIMIT_PX, Math.max(1, Math.round(side * STEP_RATIO)))

    return new MoveOffset(sign.horizontal * length(frame.width), sign.vertical * length(frame.height))
  }
}
