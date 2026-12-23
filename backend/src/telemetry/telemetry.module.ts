import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AnalysisModule } from '../analysis/analysis.module';
import { CoolingWindow } from '../analysis/entities/cooling-window.entity';
import { AnomalyAlert } from '../analysis/entities/anomaly-alert.entity';
import { HardwareErrorEvent } from './entities/hardware-error-event.entity';
import { TelemetrySnapshot } from './entities/telemetry-snapshot.entity';
import { TelemetrySummary } from './entities/telemetry-summary.entity';
import { TelemetryController } from './telemetry.controller';
import { TelemetryGateway } from './telemetry.gateway';
import { TelemetryService } from './telemetry.service';
import { Diagnostic, Outcome } from './entities/diagnostic.entity';
import { ReliabilityService } from './reliability.service';

@Module({
  imports: [
    AnalysisModule,
    TypeOrmModule.forFeature([
      Diagnostic,
      Outcome,
      CoolingWindow,
      TelemetrySnapshot,
      HardwareErrorEvent,
      TelemetrySummary,
      AnomalyAlert,
    ]),
  ],
  controllers: [TelemetryController],
  providers: [TelemetryService, TelemetryGateway, ReliabilityService],
  exports: [TelemetryService, ReliabilityService],
})
export class TelemetryModule {}
