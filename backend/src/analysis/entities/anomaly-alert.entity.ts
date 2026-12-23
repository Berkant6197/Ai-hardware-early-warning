import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export type AnomalyCategory =
  | 'THERMAL_THROTTLING'
  | 'REPEATED_HEAT'
  | 'COOLING_DRIFT'
  | 'PERSONAL_PATTERN'
  | 'SMART_HEALTH'
  | 'BATTERY_WEAR'
  | 'GPU_FAN_FAILURE'
  | 'VRAM_BOTTLENECK'
  | 'RAM_LEAK'
  | 'DISK_IO_DEGRADATION'
  | 'WHEA_HARDWARE_ERROR'
  | 'CPU_SATURATION'
  | 'TEST_NOTIFICATION'
  | 'MULTIVARIATE_ZSCORE';

export type AnomalySeverity = 'INFO' | 'WARNING' | 'CRITICAL';
export type HardwareComponent = 'CPU' | 'GPU' | 'RAM' | 'DISK' | 'SYSTEM';

@Entity({ name: 'anomaly_alerts' })
export class AnomalyAlert {
  @PrimaryGeneratedColumn()
  id: number;

  @Index()
  @Column({ type: 'varchar', length: 128 })
  host: string;

  @Index()
  @Column({ type: 'varchar', length: 64 })
  detectedAtIso: string;

  @Index()
  @Column({ type: 'bigint' })
  detectedAtMs: number;

  @Column({ type: 'varchar', length: 64 })
  category: AnomalyCategory;

  @Column({ type: 'varchar', length: 16 })
  severity: AnomalySeverity;

  @Column({ type: 'varchar', length: 16 })
  component: HardwareComponent;

  @Column({ type: 'varchar', length: 200 })
  title: string;

  @Column({ type: 'text' })
  description: string;

  @Column({ type: 'float' })
  confidence: number;

  @Column({ type: 'text' })
  metricsJson: string;

  @Column({ type: 'integer', default: 0 })
  acknowledged: number;
}
