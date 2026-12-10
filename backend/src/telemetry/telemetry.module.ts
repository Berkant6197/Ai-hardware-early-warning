import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AnalysisModule } from '../analysis/analysis.module';
import { AnomalyAlert } from '../analysis/entities/anomaly-alert.entity';
import { HardwareErrorEvent } from './entities/hardware-error-event.entity';
import { TelemetrySnapshot } from './entities/telemetry-snapshot.entity';
import { TelemetrySummary } from './entities/telemetry-summary.entity';
import { TelemetryController } from './telemetry.controller';
import { TelemetryGateway } from './telemetry.gateway';
import { TelemetryService } from './telemetry.service';

@Module({
  imports: [
    AnalysisModule,
    TypeOrmModule.forFeature([
      TelemetrySnapshot,
      HardwareErrorEvent,
      TelemetrySummary,
      AnomalyAlert,
    ]),
  ],
  controllers: [TelemetryController],
  providers: [TelemetryService, TelemetryGateway],
  exports: [TelemetryService],
})
export class TelemetryModule {}
