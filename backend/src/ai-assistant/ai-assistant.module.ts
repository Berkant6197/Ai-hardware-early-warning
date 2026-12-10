import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AnalysisModule } from '../analysis/analysis.module';
import { HardwareErrorEvent } from '../telemetry/entities/hardware-error-event.entity';
import { TelemetrySnapshot } from '../telemetry/entities/telemetry-snapshot.entity';
import { TelemetryModule } from '../telemetry/telemetry.module';
import { AiAssistantController } from './ai-assistant.controller';
import { AiAssistantService } from './ai-assistant.service';
import { HealthReport } from './entities/health-report.entity';
import { LlmProviderService } from './llm-provider.service';
import { RagService } from './rag.service';

@Module({
  imports: [
    AnalysisModule,
    TelemetryModule,
    TypeOrmModule.forFeature([
      HealthReport,
      TelemetrySnapshot,
      HardwareErrorEvent,
    ]),
  ],
  controllers: [AiAssistantController],
  providers: [RagService, LlmProviderService, AiAssistantService],
  exports: [AiAssistantService, RagService],
})
export class AiAssistantModule {}
