import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity({ name: 'telemetry_summaries' })
@Index(['host', 'windowType', 'windowEndIso'])
export class TelemetrySummary {
  @PrimaryGeneratedColumn()
  id: number;

  // Legacy summaries lack provenance and may aggregate multiple devices.
  @Index({ unique: true })
  @Column({ type: 'text', nullable: true })
  deviceWindowKey: string | null;

  @Column({ type: 'varchar', length: 128 })
  host: string;

  @Index()
  @Column({ type: 'varchar', length: 16 })
  windowType: '1m' | '5m' | '1h' | '1d' | '1w';

  @Index()
  @Column({ type: 'varchar', length: 64 })
  windowStartIso: string;

  @Column({ type: 'varchar', length: 64 })
  windowEndIso: string;

  @Column({ type: 'integer' })
  sampleCount: number;

  @Column({ type: 'integer', nullable: true })
  observedMinutes: number | null;

  @Column({ type: 'integer', nullable: true })
  underLoadSampleCount: number | null;

  @Column({ type: 'float' })
  cpuAvg: number;

  @Column({ type: 'float' })
  cpuMax: number;

  @Column({ type: 'float', nullable: true })
  cpuP95: number | null;

  @Column({ type: 'float', nullable: true })
  cpuTempAvg: number | null;

  @Column({ type: 'float', nullable: true })
  ramTempAvg: number | null;

  @Column({ type: 'float', nullable: true })
  cpuTempMax: number | null;

  @Column({ type: 'simple-json', nullable: true })
  sensorCounts: Record<string, number> | null;

  @Column({ type: 'float' })
  ramAvg: number;

  @Column({ type: 'float' })
  ramMax: number;

  @Column({ type: 'float', nullable: true })
  gpuLoadAvg: number | null;

  @Column({ type: 'float', nullable: true })
  gpuLoadMax: number | null;

  @Column({ type: 'float', nullable: true })
  gpuTempAvg: number | null;

  @Column({ type: 'float', nullable: true })
  gpuTempMax: number | null;

  @Column({ type: 'float', nullable: true })
  gpuTempSlopePerMin: number | null;

  @Column({ type: 'float', nullable: true })
  gpuVramAvg: number | null;

  @Column({ type: 'float', nullable: true })
  gpuVramMax: number | null;

  @Column({ type: 'float', nullable: true })
  gpuPowerAvg: number | null;

  @Column({ type: 'float', default: 0 })
  diskReadAvg: number;

  @Column({ type: 'float', default: 0 })
  diskWriteAvg: number;

  @Column({ type: 'integer', default: 0 })
  errorCount: number;

  @Column({ type: 'integer', default: 0 })
  warningCount: number;

  @Column({ type: 'integer', default: 0 })
  criticalCount: number;

  @Column({ type: 'float' })
  healthScore: number;
}
