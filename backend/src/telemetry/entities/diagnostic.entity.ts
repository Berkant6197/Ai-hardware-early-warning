import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export interface Drive {
  key: string | null; model: string; kind: string; source: string; health: string;
  wear?: number | null; hours?: number | null; reads?: number | null; writes?: number | null;
  mediaErrors?: number; critical?: number; smart5?: number; smart197?: number; smart198?: number;
  sectorWarning?: boolean | null;
  spare?: number; temperature?: number | null; unitsRead?: number; unitsWritten?: number;
  cycles?: number; busy?: number; unsafe?: number; ata?: Record<string, number>;
}
export interface Diagnostics {
  measuredAt: string;
  disks: Drive[];
  batteries: Array<{key: string; design: number; full: number}>;
  dumps: Array<{writtenMs: number; status: string; code?: string; process?: string; image?: string; processor?: string; limited?: boolean}>;
  dumpState: string;
  batteryState: string;
  diskState: string;
}

@Entity('device_diagnostics')
@Index(['host', 'time'], { unique: true })
export class Diagnostic {
  @PrimaryGeneratedColumn()
  id: number;
  @Column({ type: 'varchar', length: 128 })
  host: string;
  @Column({ type: 'bigint' })
  time: number;
  @Column({ type: 'simple-json' })
  data: Diagnostics;
}

@Entity('prediction_outcomes')
@Index(['host', 'startMs'])
@Index(['status', 'endMs'])
export class Outcome {
  @PrimaryGeneratedColumn()
  id: number;
  @Column({ unique: true })
  alertId: number;
  @Column({ type: 'varchar', length: 128 })
  host: string;
  @Column({ type: 'bigint' })
  startMs: number;
  @Column({ type: 'bigint' })
  endMs: number;
  @Column({ type: 'varchar' })
  metric: 'ramUsagePct' | 'gpuTempC' | 'gpuVramPct' | 'diskHealth';
  @Column({ type: 'varchar', nullable: true })
  device: string | null;
  @Column({ type: 'float' })
  threshold: number;
  @Column({ type: 'varchar', default: 'pending' })
  status: 'pending' | 'hit' | 'miss' | 'unknown';
  @Column({ type: 'integer', nullable: true })
  leadSeconds: number | null;
}
