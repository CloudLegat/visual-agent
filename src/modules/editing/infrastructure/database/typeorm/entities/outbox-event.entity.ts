import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm'

import { AbstractEntity } from '@/libs/typeorm/abstract-entity'

@Entity('outbox_events')
export class OutboxEventEntity extends AbstractEntity {
  @PrimaryGeneratedColumn('uuid', { name: 'id' })
  public readonly id!: string

  @Column({ name: 'available_at', type: 'timestamptz' })
  public readonly availableAt!: Date

  @Column({ length: 100, name: 'event_type', type: 'varchar' })
  public readonly eventType!: string

  @Column({ length: 255, name: 'exchange_name', type: 'varchar' })
  public readonly exchangeName!: string

  @Column({ name: 'payload', type: 'jsonb' })
  public readonly payload!: object

  @Column({ name: 'published_at', nullable: true, type: 'timestamptz' })
  public readonly publishedAt!: Date | null

  @Column({ length: 255, name: 'routing_key', type: 'varchar' })
  public readonly routingKey!: string

  @Column({ insert: false, name: 'sequence', type: 'bigint', update: false })
  public readonly sequence!: string
}
