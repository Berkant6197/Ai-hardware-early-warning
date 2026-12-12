import {
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { Request } from 'express';
import { findLatestSnapshot, isLiveTelemetry } from '../telemetry/current-telemetry';
import { TelemetrySnapshot } from '../telemetry/entities/telemetry-snapshot.entity';
import { AnomalyDetectorService } from './anomaly-detector.service';
import { HealthScoreService } from './health-score.service';

@ApiTags('Analysis & Anomaly Detection')
@Controller('api/analysis')
export class AnalysisController {
  constructor(
    private readonly anomalyDetector: AnomalyDetectorService,
    private readonly healthScoreService: HealthScoreService,
    @InjectRepository(TelemetrySnapshot)
    private readonly snapshotRepo: Repository<TelemetrySnapshot>,
  ) {}

  @Get('health-score')
  @ApiOperation({
    summary: 'Compute weighted hardware health score (0-100), trends, and correlations',
  })
  @ApiQuery({ name: 'host', required: false })
  @ApiQuery({ name: 'minutes', required: false, example: 15 })
  getHealthScore(
    @Query('host') host?: string,
    @Query('minutes') minutes?: string,
  ) {
    const mins = Math.max(1, Number(minutes) || 15);
    return this.healthScoreService.getHealthScore(host, mins);
  }

  @Get('alerts')
  @ApiOperation({ summary: 'List detected multivariate anomaly alerts' })
  @ApiQuery({ name: 'host', required: false })
  @ApiQuery({ name: 'severity', required: false, enum: ['INFO', 'WARNING', 'CRITICAL'] })
  @ApiQuery({ name: 'unacknowledgedOnly', required: false, type: Boolean })
  @ApiQuery({ name: 'limit', required: false, example: 50 })
  getAlerts(
    @Query('host') host?: string,
    @Query('severity') severity?: string,
    @Query('unacknowledgedOnly') unacknowledgedOnly?: string,
    @Query('limit') limit?: string,
  ) {
    return this.anomalyDetector.getAlerts({
      host,
      severity,
      unacknowledgedOnly: unacknowledgedOnly === 'true',
      limit: Math.min(500, Math.max(1, Number(limit) || 50)),
    });
  }

  @Get('alerts/groups')
  async getAlertGroups(@Query('host') host?: string) {
    const resolved = host ?? (await findLatestSnapshot(this.snapshotRepo))?.host;
    return resolved ? this.anomalyDetector.getAlertGroups(resolved) : { active: [], history: [] };
  }

  @Post('alerts/test')
  async createTestNotification(@Req() request: Request) {
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress ?? '')) {
      throw new ForbiddenException('Test notifications are restricted to the local machine');
    }
    const latest = await findLatestSnapshot(this.snapshotRepo);
    if (!latest) throw new NotFoundException('No device available for the notification test');
    return this.anomalyDetector.createTestNotification(latest.host);
  }

  @Patch('alerts/:id/ack')
  @ApiOperation({ summary: 'Acknowledge an anomaly alert by ID' })
  acknowledgeAlert(@Param('id', ParseIntPipe) id: number) {
    return this.anomalyDetector.acknowledgeAlert(id);
  }

  @Post('evaluate')
  @ApiOperation({ summary: 'Run anomaly detection on the latest stored snapshot' })
  @ApiQuery({ name: 'host', required: false })
  async evaluateLatest(@Query('host') host?: string) {
    const latest = await findLatestSnapshot(this.snapshotRepo, host);
    if (!latest) {
      throw new NotFoundException('No telemetry snapshots found to evaluate');
    }
    const evaluation = isLiveTelemetry(latest.timestampMs)
      ? await this.anomalyDetector.evaluateSnapshot(latest)
      : null;
    const alerts = evaluation?.alerts ?? [];
    return {
      snapshotId: latest.id,
      host: latest.host,
      workloadState: evaluation?.workloadState ?? 'INSUFFICIENT_DATA',
      detectedCount: alerts.length,
      alerts,
    };
  }
}
