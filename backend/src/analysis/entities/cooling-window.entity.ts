import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import type { CoolingPoint } from '../cooling-profile';

@Entity({ name: 'cooling_windows' })
@Index(['host', 'endMs'], { unique: true })
export class CoolingWindow {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'varchar', length: 128 })
  host: string;

  @Column({ type: 'bigint' })
  endMs: number;

  @Column({ type: 'simple-json' })
  points: CoolingPoint[];
}
