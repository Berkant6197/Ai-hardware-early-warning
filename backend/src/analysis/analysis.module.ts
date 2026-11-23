import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { HardwareErrorEvent } from '../telemetry/entities/hardware-error-event.entity';
import { TelemetrySnapshot } from '../telemetry/entities/telemetry-snapshot.entity';
import { AnalysisController } from './analysis.controller';
import { AnomalyDetectorService } from './anomaly-detector.service';
import { AnomalyAlert } from './entities/anomaly-alert.entity';
import { HealthScoreService } from './health-score.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      AnomalyAlert,
      TelemetrySnapshot,
      HardwareErrorEvent,
    ]),
  ],
  controllers: [AnalysisController],
  providers: [AnomalyDetectorService, HealthScoreService],
  exports: [AnomalyDetectorService, HealthScoreService],
})
export class AnalysisModule {}
