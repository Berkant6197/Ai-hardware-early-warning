import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import { AnomalyDetectorService } from '../analysis/anomaly-detector.service';
import { CreateTelemetryDto } from './dto/create-telemetry.dto';
import { HardwareErrorEvent } from './entities/hardware-error-event.entity';
import { TelemetrySnapshot } from './entities/telemetry-snapshot.entity';
import { TelemetrySummary } from './entities/telemetry-summary.entity';
import { TelemetryGateway } from './telemetry.gateway';

export type WindowType = '1m' | '5m' | '1h';

const WINDOW_DURATION_MS: Record<WindowType, number> = {
  '1m': 60_000,
  '5m': 300_000,
  '1h': 3_600_000,
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function avg(values: number[]): number {
  return values.length ? round2(values.reduce((acc, v) => acc + v, 0) / values.length) : 0;
}

function maxVal(values: number[]): number {
  return values.length ? round2(Math.max(...values)) : 0;
}

function percentile95(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return round2(sorted[idx]);
}

function linearSlopePerMin(points: Array<{ tMs: number; val: number }>): number | null {
  if (points.length < 3) return null;
  const t0 = points[0].tMs;
  const xs = points.map((p) => (p.tMs - t0) / 60_000);
  const ys = points.map((p) => p.val);
  const n = xs.length;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;

  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    num += dx * (ys[i] - meanY);
    den += dx * dx;
  }
  if (Math.abs(den) < 1e-9) return 0;
  return round2(num / den);
}

@Injectable()
export class TelemetryService {
  private readonly logger = new Logger(TelemetryService.name);

  constructor(
    @InjectRepository(TelemetrySnapshot)
    private readonly snapshotRepo: Repository<TelemetrySnapshot>,
    @InjectRepository(HardwareErrorEvent)
    private readonly errorRepo: Repository<HardwareErrorEvent>,
    @InjectRepository(TelemetrySummary)
    private readonly summaryRepo: Repository<TelemetrySummary>,
    private readonly gateway: TelemetryGateway,
    private readonly anomalyDetector: AnomalyDetectorService,
  ) {}

  async ingest(dto: CreateTelemetryDto) {
    const host = dto.host_profile?.hostname || 'localhost';
    const parsedMs = Date.parse(dto.timestamp);
    const timestampMs = Number.isFinite(parsedMs) ? parsedMs : Date.now();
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

    let storedErrors = 0;
    for (const err of hwErrors) {
      const exists = await this.errorRepo.findOne({
        where: { host, recordNumber: err.record_number },
      });
      if (!exists) {
        await this.errorRepo.save(
          this.errorRepo.create({
            host,
            recordNumber: err.record_number,
            eventId: err.event_id,
            source: err.source,
            eventType: err.event_type,
            occurredAtIso: err.time,
            message: err.message,
          }),
        );
        storedErrors += 1;
      }
    }

    const detectedAlerts = await this.anomalyDetector.evaluateSnapshot(saved, dto);

    const formatted = this.formatSnapshot(saved);
    this.gateway.emitTelemetryUpdate(formatted);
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
      hardwareErrorsStored: storedErrors,
      detectedAlerts: detectedAlerts.length,
    };
  }

  async getLatest(host?: string) {
    const row = await this.snapshotRepo.findOne({
      where: host ? { host } : {},
      order: { id: 'DESC' },
    });
    return row ? this.formatSnapshot(row) : null;
  }

  async getHistory(minutes = 60, limit = 300, host?: string) {
    const cutoffMs = Date.now() - minutes * 60_000;
    const rows = await this.snapshotRepo.find({
      where: host
        ? { host, timestampMs: MoreThanOrEqual(cutoffMs) }
        : { timestampMs: MoreThanOrEqual(cutoffMs) },
      order: { timestampMs: 'ASC' },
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

  async computeSummary(windowType: WindowType = '1m', host?: string) {
    const durationMs = WINDOW_DURATION_MS[windowType] || WINDOW_DURATION_MS['1m'];
    const nowMs = Date.now();
    const windowStartMs = nowMs - durationMs;

    const snapshots = await this.snapshotRepo.find({
      where: host
        ? { host, timestampMs: MoreThanOrEqual(windowStartMs) }
        : { timestampMs: MoreThanOrEqual(windowStartMs) },
      order: { timestampMs: 'ASC' },
    });

    if (snapshots.length === 0) {
      return {
        windowType,
        sampleCount: 0,
        message: 'No telemetry samples found in the requested time window.',
      };
    }

    const resolvedHost = host || snapshots[snapshots.length - 1].host;
    const cpuValues = snapshots.map((s) => s.cpuUsagePct);
    const ramValues = snapshots.map((s) => s.ramUsagePct);
    const gpuLoads = snapshots.map((s) => s.gpuLoadPct).filter((v): v is number => v !== null);
    const gpuTemps = snapshots.map((s) => s.gpuTempC).filter((v): v is number => v !== null);
    const gpuVrams = snapshots.map((s) => s.gpuVramPct).filter((v): v is number => v !== null);
    const gpuPowers = snapshots.map((s) => s.gpuPowerW).filter((v): v is number => v !== null);
    const gpuTempPoints = snapshots
      .filter((s): s is TelemetrySnapshot & { gpuTempC: number } => s.gpuTempC !== null)
      .map((s) => ({ tMs: Number(s.timestampMs), val: s.gpuTempC }));

    const errorCount = snapshots.reduce((sum, s) => sum + s.hardwareErrorCount, 0);
    const warningCount = snapshots.filter((s) => s.edgeSeverity === 'WARNING').length;
    const criticalCount = snapshots.filter((s) => s.edgeSeverity === 'CRITICAL').length;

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

    const summary = this.summaryRepo.create({
      host: resolvedHost,
      windowType,
      windowStartIso: new Date(windowStartMs).toISOString(),
      windowEndIso: new Date(nowMs).toISOString(),
      sampleCount: snapshots.length,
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
    });

    return this.summaryRepo.save(summary);
  }

  async getSummaries(windowType: WindowType = '1m', limit = 60, host?: string) {
    return this.summaryRepo.find({
      where: host ? { host, windowType } : { windowType },
      order: { id: 'DESC' },
      take: limit,
    });
  }

  async getTotalCount(): Promise<number> {
    return this.snapshotRepo.count();
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async handleScheduledSummarization(): Promise<void> {
    try {
      const result = await this.computeSummary('1m');
      if ('id' in result) {
        this.logger.debug(
          `Scheduled 1m summary saved: samples=${result.sampleCount}, health=${result.healthScore}`,
        );
      }
    } catch (err) {
      this.logger.warn(`Scheduled 1m summarization skipped: ${String(err)}`);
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
