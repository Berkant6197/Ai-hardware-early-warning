import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export type ReportRiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' | 'UNKNOWN';

@Entity({ name: 'health_reports' })
export class HealthReport {
  @PrimaryGeneratedColumn()
  id: number;

  @Index()
  @Column({ type: 'varchar', length: 128 })
  host: string;

  @Index()
  @Column({ type: 'varchar', length: 64 })
  createdAtIso: string;

  @Column({ type: 'varchar', length: 32 })
  provider: string;

  @Column({ type: 'varchar', length: 64 })
  model: string;

  @Column({ type: 'float', nullable: true })
  healthScore: number | null;

  @Column({ type: 'varchar', length: 16 })
  riskLevel: ReportRiskLevel;

  @Column({ type: 'varchar', length: 200 })
  summaryTitle: string;

  @Column({ type: 'text' })
  executiveSummary: string;

  @Column({ type: 'text' })
  rootCauseAnalysis: string;

  @Column({ type: 'text' })
  recommendationsJson: string;

  @Column({ type: 'text' })
  ragCitationsJson: string;

  @Column({ type: 'integer', default: 0 })
  promptTokensEst: number;

  @Column({ type: 'integer', default: 0 })
  latencyMs: number;
}
