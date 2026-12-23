import { CreateDateColumn, UpdateDateColumn } from 'typeorm'

export abstract class AbstractEntity {
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public readonly createdAt!: Date

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  public readonly updatedAt!: Date
}
