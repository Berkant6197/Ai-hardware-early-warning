import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity({ name: 'telemetry_snapshots' })
@Index(['host', 'timestampMs'])
export class TelemetrySnapshot {
  @PrimaryGeneratedColumn()
  id: number;

  @Index()
  @Column({ type: 'varchar', length: 128 })
  host: string;

  @Index()
  @Column({ type: 'varchar', length: 64 })
  timestampIso: string;

  @Index()
  @Column({ type: 'bigint' })
  timestampMs: number;

  @Column({ type: 'float' })
  cpuUsagePct: number;

  @Column({ type: 'float', nullable: true })
  cpuFreqMhz: number | null;

  @Column({ type: 'float', nullable: true })
  cpuTempC: number | null;

  @Column({ type: 'float', nullable: true })
  ramTempC: number | null;

  @Column({ type: 'float' })
  ramUsagePct: number;

  @Column({ type: 'float' })
  ramUsedGb: number;

  @Column({ type: 'float' })
  ramTotalGb: number;

  @Column({ type: 'varchar', length: 128, nullable: true })
  gpuName: string | null;

  @Column({ type: 'float', nullable: true })
  gpuLoadPct: number | null;

  @Column({ type: 'float', nullable: true })
  gpuTempC: number | null;

  @Column({ type: 'float', nullable: true })
  gpuVramPct: number | null;

  @Column({ type: 'float', nullable: true })
  gpuPowerW: number | null;

  @Column({ type: 'float', nullable: true })
  gpuFanPct: number | null;

  @Column({ type: 'float', default: 0 })
  diskReadMbS: number;

  @Column({ type: 'float', default: 0 })
  diskWriteMbS: number;

  @Column({ type: 'float', default: 0 })
  diskMaxUsagePct: number;

  @Column({ type: 'integer', default: 0 })
  hardwareErrorCount: number;

  @Column({ type: 'varchar', length: 32, default: 'NORMAL' })
  edgeSeverity: string;

  @Column({ type: 'text', nullable: true })
  edgeFlagsJson: string | null;

  @Column({ type: 'text' })
  rawPayloadJson: string;
}
