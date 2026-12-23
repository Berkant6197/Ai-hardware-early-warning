import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { TypeOrmModule } from '@nestjs/typeorm';
import * as fs from 'fs';
import * as path from 'path';
import { AppController } from './app.controller';
import { AiAssistantModule } from './ai-assistant/ai-assistant.module';
import { HealthReport } from './ai-assistant/entities/health-report.entity';
import { AnalysisModule } from './analysis/analysis.module';
import { CoolingWindow } from './analysis/entities/cooling-window.entity';
import { AnomalyAlert } from './analysis/entities/anomaly-alert.entity';
import { HardwareErrorEvent } from './telemetry/entities/hardware-error-event.entity';
import { TelemetrySnapshot } from './telemetry/entities/telemetry-snapshot.entity';
import { TelemetrySummary } from './telemetry/entities/telemetry-summary.entity';
import { TelemetryModule } from './telemetry/telemetry.module';
import { Diagnostic, Outcome } from './telemetry/entities/diagnostic.entity';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    ScheduleModule.forRoot(),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const dbType = config.get<string>('DB_TYPE', 'sqlite').toLowerCase();
        const entities = [
          Diagnostic,
          Outcome,
          CoolingWindow,
          TelemetrySnapshot,
          HardwareErrorEvent,
          TelemetrySummary,
          AnomalyAlert,
          HealthReport,
        ];

        if (dbType === 'postgres') {
          return {
            type: 'postgres' as const,
            host: config.get<string>('POSTGRES_HOST', 'localhost'),
            port: Number(config.get<string>('POSTGRES_PORT', '5432')),
            username: config.get<string>('POSTGRES_USER', 'tez_user'),
            password: config.get<string>('POSTGRES_PASSWORD', 'tez_pass'),
            database: config.get<string>('POSTGRES_DB', 'hardware_telemetry'),
            entities,
            synchronize: true,
          };
        }

        const sqlitePath = path.resolve(
          process.cwd(),
          config.get<string>('SQLITE_PATH', 'data/telemetry.sqlite'),
        );
        fs.mkdirSync(path.dirname(sqlitePath), { recursive: true });

        return {
          type: 'sqljs' as const,
          location: sqlitePath,
          autoSave: true,
          entities,
          synchronize: true,
        };
      },
    }),
    TelemetryModule,
    AnalysisModule,
    AiAssistantModule,
  ],
  controllers: [AppController],
})
export class AppModule {}
