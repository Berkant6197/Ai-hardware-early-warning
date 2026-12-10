import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, IsNull, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { AnomalyDetectorService } from '../analysis/anomaly-detector.service';
import { AnomalyAlert } from '../analysis/entities/anomaly-alert.entity';
import { linearSlopePerMin, round2 } from '../analysis/math.util';
import { describeWorkload, isUnderLoad } from '../analysis/workload';
import { CreateTelemetryDto } from './dto/create-telemetry.dto';
import { HardwareErrorEvent } from './entities/hardware-error-event.entity';
import { TelemetrySnapshot } from './entities/telemetry-snapshot.entity';
import { TelemetrySummary } from './entities/telemetry-summary.entity';
import { findHardwareEventsInWindow } from './hardware-events';
import { TelemetryGateway } from './telemetry.gateway';
import { findLatestSnapshot, isLiveTelemetry } from './current-telemetry';

export const SUMMARY_WINDOWS = ['1m', '5m', '1h', '1w'] as const;
export type WindowType = typeof SUMMARY_WINDOWS[number];

const WINDOW_DURATION_MS: Record<WindowType, number> = {
  '1m': 60_000,
  '5m': 300_000,
  '1h': 3_600_000,
  '1w': 7 * 24 * 3_600_000,
};

function avg(values: number[]): number {
  return values.length ? round2(values.reduce((acc, v) => acc + v, 0) / values.length) : 0;
}

function maxVal(values: number[]): number {
  return values.length
    ? round2(values.reduce((max, value) => Math.max(max, value), -Infinity))
    : 0;
}

function percentile95(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return round2(sorted[idx]);
}

@Injectable()
export class TelemetryService {
  private readonly logger = new Logger(TelemetryService.name);
  private readonly deviceIngests = new Map<string, Promise<void>>();

  constructor(
    @InjectRepository(TelemetrySnapshot)
    private readonly snapshotRepo: Repository<TelemetrySnapshot>,
    @InjectRepository(HardwareErrorEvent)
    private readonly errorRepo: Repository<HardwareErrorEvent>,
    @InjectRepository(TelemetrySummary)
    private readonly summaryRepo: Repository<TelemetrySummary>,
    @InjectRepository(AnomalyAlert)
    private readonly alertRepo: Repository<AnomalyAlert>,
    private readonly gateway: TelemetryGateway,
    private readonly anomalyDetector: AnomalyDetectorService,
  ) {}

  ingest(dto: CreateTelemetryDto) {
    const host = dto.host_profile?.hostname || 'localhost';
    const previous = this.deviceIngests.get(host) ?? Promise.resolve();
    const ingest = previous.then(() => this.ingestForDevice(dto, host));
    const completed = ingest.then(() => undefined, () => undefined);
    this.deviceIngests.set(host, completed);
    return ingest.finally(() => {
      if (this.deviceIngests.get(host) === completed) this.deviceIngests.delete(host);
    });
  }

  private async ingestForDevice(dto: CreateTelemetryDto, host: string) {
    const timestampMs = Date.parse(dto.timestamp);
    if (!Number.isFinite(timestampMs) || timestampMs > Date.now() + 5_000) {
      throw new BadRequestException('timestamp must be a valid measurement time');
    }
    const primaryGpu = dto.gpu && dto.gpu.length > 0 ? dto.gpu[0] : null;
    const diskMaxUsagePct = (dto.disk?.partitions || []).reduce(
      (max, part) => Math.max(max, Number(part.usage_percent || 0)),
      0,
    );
    const hwErrors = dto.hardware_errors || [];
    const edgeSeverity = dto.edge_analysis?.severity || 'NORMAL';
    const edgeFlags = dto.edge_analysis?.flags || [];

    const snapshot = this.snapshotRepo.create({
      host,
      timestampIso: dto.timestamp,
      timestampMs,
      cpuUsagePct: Number(dto.cpu?.usage_percent ?? 0),
      cpuFreqMhz: dto.cpu?.frequency_mhz ?? null,
      cpuTempC: dto.sensors?.cpu_temp_c ?? null,
      ramUsagePct: Number(dto.ram?.usage_percent ?? 0),
      ramUsedGb: Number(dto.ram?.used_gb ?? 0),
      ramTotalGb: Number(dto.ram?.total_gb ?? 0),
      gpuName: primaryGpu?.name ?? null,
      gpuLoadPct: primaryGpu?.load_percent ?? null,
      gpuTempC: primaryGpu?.temperature_c ?? null,
      gpuVramPct: primaryGpu?.vram_usage_percent ?? null,
      gpuPowerW: primaryGpu?.power_draw_w ?? null,
      gpuFanPct: primaryGpu?.fan_speed_percent ?? null,
      diskReadMbS: Number(dto.disk?.io_stats?.read_mb_s ?? 0),
      diskWriteMbS: Number(dto.disk?.io_stats?.write_mb_s ?? 0),
      diskMaxUsagePct: round2(diskMaxUsagePct),
      hardwareErrorCount: hwErrors.length,
      edgeSeverity,
      edgeFlagsJson: JSON.stringify(edgeFlags),
      rawPayloadJson: JSON.stringify(dto),
    });

    const saved = await this.snapshotRepo.save(snapshot);

    const newHardwareErrors: NonNullable<CreateTelemetryDto['hardware_errors']> = [];
    for (const err of hwErrors) {
      const exists = await this.errorRepo.findOne({
        where: { host, recordNumber: err.record_number },
      });
      if (!exists) {
        const occurredAtMs = Date.parse(err.time);
        await this.errorRepo.save(
          this.errorRepo.create({
            host,
            recordNumber: err.record_number,
            eventId: err.event_id,
            source: err.source,
            eventType: err.event_type,
            occurredAtIso: err.time,
            occurredAtMs: Number.isFinite(occurredAtMs) ? occurredAtMs : null,
            message: err.message,
          }),
        );
        newHardwareErrors.push(err);
      }
    }

    const latest = await findLatestSnapshot(this.snapshotRepo, host);
    const live = latest?.id === saved.id && isLiveTelemetry(timestampMs);
    const evaluation = live ? await this.anomalyDetector.evaluateSnapshot(saved, {
      ...dto,
      hardware_errors: newHardwareErrors.filter((event) => isLiveTelemetry(Date.parse(event.time))),
    }) : null;
    const detectedAlerts = evaluation?.alerts ?? [];
    if (evaluation) {
      this.gateway.emitTelemetryUpdate({
        ...this.formatSnapshot(saved),
        workloadState: evaluation.workloadState,
      });
    }
    for (const alert of detectedAlerts) {
      this.gateway.emitAlert({
        id: alert.id,
        host,
        timestampIso: alert.detectedAtIso,
        category: alert.category,
        severity: alert.severity,
        component: alert.component,
        title: alert.title,
        description: alert.description,
        confidence: alert.confidence,
      });
    }

    return {
      id: saved.id,
      host,
      timestampIso: saved.timestampIso,
      edgeSeverity,
      live,
      workloadState: evaluation?.workloadState ?? null,
      hardwareErrorsStored: newHardwareErrors.length,
      detectedAlerts: detectedAlerts.length,
    };
  }

  async getLatest(host?: string) {
    const row = await findLatestSnapshot(this.snapshotRepo, host);
    if (!row) return null;
    return {
      ...this.formatSnapshot(row),
      workloadState: isLiveTelemetry(row.timestampMs)
        ? describeWorkload(await this.anomalyDetector.getRecentWindow(row))
        : 'INSUFFICIENT_DATA',
    };
  }

  async getHistory(minutes = 60, limit = 300, host?: string) {
    const cutoffMs = Date.now() - minutes * 60_000;
    const resolvedHost = host ?? (await findLatestSnapshot(this.snapshotRepo))?.host;
    if (!resolvedHost) return [];
    const rows = await this.snapshotRepo.find({
      where: { host: resolvedHost, timestampMs: MoreThanOrEqual(cutoffMs) },
      order: { timestampMs: 'ASC', id: 'ASC' },
      take: limit,
    });
    return rows.map((row) => this.formatSnapshot(row));
  }

  async getErrors(limit = 50, host?: string) {
    return this.errorRepo.find({
      where: host ? { host } : {},
      order: { id: 'DESC' },
      take: limit,
    });
  }

  async computeSummary(windowType: WindowType = '1m', host?: string, endMs = Date.now() + 1) {
    const resolvedHost = host ?? (await findLatestSnapshot(this.snapshotRepo))?.host;
    const windowStartMs = endMs - WINDOW_DURATION_MS[windowType];
    const timeRange = Between(windowStartMs, endMs - 1);

    const snapshots = resolvedHost ? await this.snapshotRepo.find({
      select: {
        timestampMs: true, cpuUsagePct: true, ramUsagePct: true, gpuLoadPct: true,
        gpuTempC: true, gpuVramPct: true, gpuPowerW: true, diskReadMbS: true, diskWriteMbS: true,
      },
      where: { host: resolvedHost, timestampMs: timeRange },
      order: { timestampMs: 'ASC' },
    }) : [];

    if (!resolvedHost || snapshots.length === 0) {
      return {
        windowType,
        sampleCount: 0,
        message: 'No telemetry samples found in the requested time window.',
      };
    }

    const cpuValues = snapshots.map((s) => s.cpuUsagePct);
    const ramValues = snapshots.map((s) => s.ramUsagePct);
    const gpuLoads = snapshots.map((s) => s.gpuLoadPct).filter((v): v is number => v !== null);
    const gpuTemps = snapshots.map((s) => s.gpuTempC).filter((v): v is number => v !== null);
    const gpuVrams = snapshots.map((s) => s.gpuVramPct).filter((v): v is number => v !== null);
    const gpuPowers = snapshots.map((s) => s.gpuPowerW).filter((v): v is number => v !== null);
    const gpuTempPoints = snapshots
      .filter((s): s is TelemetrySnapshot & { gpuTempC: number } => s.gpuTempC !== null)
      .map((s) => ({ tMs: Number(s.timestampMs), val: s.gpuTempC }));

    const errorCount = (await findHardwareEventsInWindow(this.errorRepo, resolvedHost, windowStartMs, endMs)).length;
    const warningCount = await this.alertRepo.count({
      where: { host: resolvedHost, detectedAtMs: timeRange, severity: 'WARNING' },
    });
    const criticalCount = await this.alertRepo.count({
      where: { host: resolvedHost, detectedAtMs: timeRange, severity: 'CRITICAL' },
    });

    const cpuAvgVal = avg(cpuValues);
    const ramAvgVal = avg(ramValues);
    const gpuTempMaxVal = gpuTemps.length ? maxVal(gpuTemps) : null;
    const gpuVramMaxVal = gpuVrams.length ? maxVal(gpuVrams) : null;

    const healthScore = this.calculateHealthScore({
      cpuAvg: cpuAvgVal,
      ramAvg: ramAvgVal,
      gpuTempMax: gpuTempMaxVal,
      gpuVramMax: gpuVramMaxVal,
      errorCount,
      warningCount,
      criticalCount,
    });

    const windowEndIso = new Date(endMs).toISOString();
    const deviceWindowKey = JSON.stringify([resolvedHost, windowType, windowEndIso]);
    await this.summaryRepo.upsert({
      deviceWindowKey,
      host: resolvedHost,
      windowType,
      windowStartIso: new Date(windowStartMs).toISOString(),
      windowEndIso,
      sampleCount: snapshots.length,
      observedMinutes: new Set(snapshots.map(
        (sample) => Math.floor((Number(sample.timestampMs) - windowStartMs) / 60_000),
      )).size,
      underLoadSampleCount: snapshots.filter(isUnderLoad).length,
      cpuAvg: cpuAvgVal,
      cpuMax: maxVal(cpuValues),
      cpuP95: percentile95(cpuValues),
      ramAvg: ramAvgVal,
      ramMax: maxVal(ramValues),
      gpuLoadAvg: gpuLoads.length ? avg(gpuLoads) : null,
      gpuLoadMax: gpuLoads.length ? maxVal(gpuLoads) : null,
      gpuTempAvg: gpuTemps.length ? avg(gpuTemps) : null,
      gpuTempMax: gpuTempMaxVal,
      gpuTempSlopePerMin: linearSlopePerMin(gpuTempPoints),
      gpuVramAvg: gpuVrams.length ? avg(gpuVrams) : null,
      gpuVramMax: gpuVramMaxVal,
      gpuPowerAvg: gpuPowers.length ? avg(gpuPowers) : null,
      diskReadAvg: avg(snapshots.map((s) => s.diskReadMbS)),
      diskWriteAvg: avg(snapshots.map((s) => s.diskWriteMbS)),
      errorCount,
      warningCount,
      criticalCount,
      healthScore,
    }, ['deviceWindowKey']);

    return this.summaryRepo.findOneByOrFail({ deviceWindowKey });
  }

  async getSummaries(windowType: WindowType = '1m', limit = 60, host?: string) {
    const resolvedHost = host ?? (await findLatestSnapshot(this.snapshotRepo))?.host;
    if (!resolvedHost) return [];
    return this.summaryRepo.find({
      where: { host: resolvedHost, windowType, deviceWindowKey: Not(IsNull()) },
      order: { windowEndIso: 'DESC', id: 'DESC' },
      take: limit,
    });
  }

  async getWeeklySummary(host: string) {
    const [cached] = await this.getSummaries('1w', 1, host);
    if (cached && Date.now() - Date.parse(cached.windowEndIso) < WINDOW_DURATION_MS['1h']) {
      return cached;
    }
    const summary = await this.computeSummary('1w', host);
    return 'id' in summary ? summary : null;
  }

  async getTotalCount(): Promise<number> {
    return this.snapshotRepo.count();
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async handleScheduledSummarization(): Promise<void> {
    try {
      const minute = Math.floor(Date.now() / 60_000) * 60_000;
      await this.summarizeDevices('1m', minute);
      if (minute % WINDOW_DURATION_MS['1h'] === 0) {
        await this.summarizeDevices('1w', minute);
      }
    } catch (err) {
      this.logger.warn(`Scheduled 1m summarization skipped: ${String(err)}`);
    }
  }

  private async summarizeDevices(windowType: WindowType, endMs: number) {
    const hosts = await this.snapshotRepo.createQueryBuilder('sample')
      .select('sample.host', 'host').distinct(true)
      .where({ timestampMs: Between(endMs - WINDOW_DURATION_MS[windowType], endMs - 1) })
      .getRawMany<{ host: string }>();

    for (const { host } of hosts) {
      await this.computeSummary(windowType, host, endMs);
    }
  }

  private calculateHealthScore(input: {
    cpuAvg: number;
    ramAvg: number;
    gpuTempMax: number | null;
    gpuVramMax: number | null;
    errorCount: number;
    warningCount: number;
    criticalCount: number;
  }): number {
    let score = 100;
    if (input.cpuAvg > 85) score -= (input.cpuAvg - 85) * 0.8;
    if (input.ramAvg > 85) score -= (input.ramAvg - 85) * 0.8;
    if (input.gpuTempMax !== null && input.gpuTempMax > 78) {
      score -= (input.gpuTempMax - 78) * 1.5;
    }
    if (input.gpuVramMax !== null && input.gpuVramMax > 85) {
      score -= (input.gpuVramMax - 85) * 0.7;
    }
    score -= Math.min(35, input.errorCount * 8);
    score -= Math.min(15, input.warningCount * 1.5);
    score -= Math.min(30, input.criticalCount * 5);
    return round2(Math.max(0, Math.min(100, score)));
  }

  private formatSnapshot(row: TelemetrySnapshot) {
    return {
      id: row.id,
      host: row.host,
      dataStatus: isLiveTelemetry(row.timestampMs) ? 'CURRENT' : 'STALE',
      timestampIso: row.timestampIso,
      timestampMs: Number(row.timestampMs),
      cpuUsagePct: row.cpuUsagePct,
      cpuFreqMhz: row.cpuFreqMhz,
      cpuTempC: row.cpuTempC,
      ramUsagePct: row.ramUsagePct,
      ramUsedGb: row.ramUsedGb,
      ramTotalGb: row.ramTotalGb,
      gpuName: row.gpuName,
      gpuLoadPct: row.gpuLoadPct,
      gpuTempC: row.gpuTempC,
      gpuVramPct: row.gpuVramPct,
      gpuPowerW: row.gpuPowerW,
      gpuFanPct: row.gpuFanPct,
      diskReadMbS: row.diskReadMbS,
      diskWriteMbS: row.diskWriteMbS,
      diskMaxUsagePct: row.diskMaxUsagePct,
      hardwareErrorCount: row.hardwareErrorCount,
      edgeSeverity: row.edgeSeverity,
      edgeFlags: row.edgeFlagsJson ? (JSON.parse(row.edgeFlagsJson) as string[]) : [],
    };
  }
}
