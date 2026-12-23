import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm'

import type { JobStatus } from '@/modules/editing/application/ports/editing-store.port'
import type { EditOperation } from '@/modules/editing/domain/edit-session'

import { AbstractEntity } from '@/libs/typeorm/abstract-entity'

@Entity('edit_jobs')
export class EditJobEntity extends AbstractEntity {
  @PrimaryGeneratedColumn('uuid', { name: 'id' })
  public readonly id!: string

  @Column({ name: 'attempts', type: 'integer' })
  public readonly attempts!: number

  @Column({ name: 'error_code', nullable: true, type: 'varchar' })
  public readonly errorCode!: string | null

  @Column({ name: 'operation', type: 'varchar' })
  public readonly operation!: EditOperation

  @Column({ name: 'owner_id', type: 'varchar' })
  public readonly ownerId!: string

  @Column({ name: 'result_revision', nullable: true, type: 'integer' })
  public readonly resultRevision!: number | null

  @Column({ name: 'session_id', type: 'uuid' })
  public readonly sessionId!: string

  @Column({ name: 'status', type: 'varchar' })
  public readonly status!: JobStatus
}
