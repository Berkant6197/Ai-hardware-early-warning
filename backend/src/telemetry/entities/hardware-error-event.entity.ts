import { Column, Entity, Index, PrimaryGeneratedColumn, Unique } from 'typeorm';

@Entity({ name: 'hardware_error_events' })
@Unique('UQ_host_record_number_time', ['host', 'recordNumber', 'occurredAtIso'])
@Index(['host', 'occurredAtMs'])
export class HardwareErrorEvent {
  @PrimaryGeneratedColumn()
  id: number;

  @Index()
  @Column({ type: 'varchar', length: 128 })
  host: string;

  @Column({ type: 'integer' })
  recordNumber: number;

  @Column({ type: 'integer' })
  eventId: number;

  @Column({ type: 'varchar', length: 128 })
  source: string;

  @Column({ type: 'varchar', length: 32 })
  eventType: string;

  @Index()
  @Column({ type: 'varchar', length: 64 })
  occurredAtIso: string;

  @Column({ type: 'bigint', nullable: true })
  occurredAtMs: number | null;

  @Column({ type: 'text' })
  message: string;
}
