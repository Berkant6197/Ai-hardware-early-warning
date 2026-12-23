import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, IsNull, LessThan, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { AnomalyDetectorService } from '../analysis/anomaly-detector.service';
import { AnomalyAlert } from '../analysis/entities/anomaly-alert.entity';
import { linearSlopePerMin, round2 } from '../analysis/math.util';
import { getRecordedProcesses } from '../analysis/memory-trend';
import { heatAdvice, heatPatterns, heatThresholds } from '../analysis/history-insights';
import { CoolingWindow } from '../analysis/entities/cooling-window.entity';
import { COOLING_HISTORY, COOLING_INTERVAL, compareCooling, deviceKey, observations, summarizeCooling } from '../analysis/cooling-profile';
import { describeWorkload, isUnderLoad } from '../analysis/workload';
import { CreateTelemetryDto } from './dto/create-telemetry.dto';
import { HardwareErrorEvent } from './entities/hardware-error-event.entity';
import { TelemetrySnapshot } from './entities/telemetry-snapshot.entity';
import { TelemetrySummary } from './entities/telemetry-summary.entity';
import { findHardwareEventsInWindow } from './hardware-events';
import { TelemetryGateway } from './telemetry.gateway';
import { ReliabilityService } from './reliability.service';
import { personalProfile } from '../analysis/personal-profile';
import { personalFusion } from '../analysis/personal-fusion';
import { findLatestSnapshot, isLiveTelemetry } from './current-telemetry';
import type { HistoryRequest } from '../analysis/history-period';
import { periodReport } from '../analysis/period-report';

export const SUMMARY_WINDOWS = ['1m', '5m', '1h', '1d', '1w'] as const;
export type WindowType = typeof SUMMARY_WINDOWS[number];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ALERT_CONTEXT_MS = 120_000;
const WINDOW_DURATION_MS: Record<WindowType, number> = {
  '1m': 60_000,
  '5m': 300_000,
  '1h': HOUR,
  '1d': DAY,
  '1w': 7 * DAY,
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

const CPU_FAN_NAME =
  /^(?:cpu|processor|apu|main)[\s_-]*(?:(?:cooling|opt|optional|pump|aio)[\s_-]*)?(?:fan|pump)(?:[\s_#-]*\d+)?(?:\s*\(rpm\))?$|^cpu[\s_-]*(?:opt|fan\d*)\b|^aio[\s_-]*pump\b|^fan[\s_-]*cpu(?:[\s_#-]*\d+)?$/i;
const GPU_FAN_NAME =
  /^(?:d?gpu|vga|video|graphics)[\s_-]*(?:cooling[\s_-]*)?fan(?:[\s_#-]*\d+)?$|^fan[\s_-]*(?:d?gpu|vga|video|graphics)(?:[\s_#-]*\d+)?$|^(?:d?gpu|vga)[\s_#-]*\d+[\s_-]*fan$|^gpu$/i;
const GPU_SENSOR_PREFIX = /^\/(?:gpu-nvidia|gpu-amd|atigpu|gpu-intel)\//i;

function coolingReadings(sensors: CreateTelemetryDto['sensors']) {
  const caseFans: Array<{ name: string; rpm: number }> = [];
  let cpuFanRpm: number | null = null;
  let cpuFanPct: number | null = null;
  const fans = Array.isArray(sensors?.fan_rpms) ? sensors.fan_rpms.slice(0, 32) : [];
  for (const fan of fans) {
    const name = typeof fan?.name === 'string' ? fan.name.trim() : '';
    const sensorId = typeof fan?.sensor_id === 'string' ? fan.sensor_id.trim() : '';
    const rpm = fan?.rpm;
    if (typeof rpm !== 'number' || !Number.isFinite(rpm) || rpm < 0) continue;
    const isGpuFan = GPU_SENSOR_PREFIX.test(sensorId) || GPU_FAN_NAME.test(name);
    if (!isGpuFan && CPU_FAN_NAME.test(name)) {
      cpuFanRpm = Math.max(cpuFanRpm ?? 0, rpm);
      continue;
    }
    // Keep non-zero chassis, system, and generic motherboard/EC fans while excluding GPU fans.
    if (rpm > 0 && !isGpuFan && name) {
      caseFans.push({ name: name.slice(0, 64), rpm });
    }
  }
  const controls = Array.isArray(sensors?.fan_controls) ? sensors.fan_controls.slice(0, 32) : [];
  for (const ctrl of controls) {
    const name = typeof ctrl?.name === 'string' ? ctrl.name.trim() : '';
    const sensorId = typeof ctrl?.sensor_id === 'string' ? ctrl.sensor_id.trim() : '';
    const pct = ctrl?.percent;
    if (typeof pct !== 'number' || !Number.isFinite(pct) || pct < 0 || pct > 100) continue;
    const isGpuFan = GPU_SENSOR_PREFIX.test(sensorId) || GPU_FAN_NAME.test(name);
    if (!isGpuFan && CPU_FAN_NAME.test(name)) {
      cpuFanPct = Math.max(cpuFanPct ?? 0, pct);
    }
  }
  return { cpuFanRpm, cpuFanPct, caseFans, cpuPackagePowerW: sensors?.cpu_package_power_w ?? null,
    sensorSource: sensors?.source ?? 'unavailable' };
}

function processorModel(profile: CreateTelemetryDto['host_profile']) {
  return typeof profile?.cpu_model === 'string' ? profile.cpu_model.trim().slice(0, 120) || null : null;
}

function gpuAdapters(gpus: CreateTelemetryDto['gpu']) {
  if (!Array.isArray(gpus)) return [];
  const reading = (value: number | null | undefined) =>
    typeof value === 'number' && Number.isFinite(value) ? value : null;
  return gpus.map((gpu, index) => ({
    adapterKey: typeof gpu?.id === 'number' ? String(gpu.id) : `index-${index}`,
    gpuName: typeof gpu?.name === 'string' ? gpu.name.trim().slice(0, 128) || null : null,
    gpuLoadPct: reading(gpu?.load_percent),
    gpuTempC: reading(gpu?.temperature_c),
    gpuVramPct: reading(gpu?.vram_usage_percent),
    gpuPowerW: reading(gpu?.power_draw_w),
    gpuFanPct: reading(gpu?.fan_speed_percent),
    gpuFanRpm: reading(gpu?.fan_speed_rpm),
  }));
}

@Injectable()
export class TelemetryService {
  private readonly logger = new Logger(TelemetryService.name);
  private readonly deviceIngests = new Map<string, Promise<void>>();
  private maintenanceHour = -1;
  private maintenanceRunning = false;

  constructor(
    @InjectRepository(TelemetrySnapshot)
    private readonly snapshotRepo: Repository<TelemetrySnapshot>,
    @InjectRepository(HardwareErrorEvent)
    private readonly errorRepo: Repository<HardwareErrorEvent>,
    @InjectRepository(TelemetrySummary)
    private readonly summaryRepo: Repository<TelemetrySummary>,
    @InjectRepository(CoolingWindow)
    private readonly coolingRepo: Repository<CoolingWindow>,
    @InjectRepository(AnomalyAlert)
    private readonly alertRepo: Repository<AnomalyAlert>,
    private readonly gateway: TelemetryGateway,
    private readonly anomalyDetector: AnomalyDetectorService,
    readonly reliability: ReliabilityService,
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
    if (dto.diagnostics) this.reliability.validate(timestampMs, dto.diagnostics);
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
      ramTempC: typeof dto.sensors?.ram_temp_c === 'number' &&
        dto.sensors.ram_temp_c>=1 && dto.sensors.ram_temp_c<=125 ? dto.sensors.ram_temp_c : null,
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
        where: { host, recordNumber: err.record_number, occurredAtIso: err.time },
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
    if (dto.diagnostics) {
      detectedAlerts.push(...await this.reliability.record(host, timestampMs, dto.diagnostics, live));
    }
    if (live) await this.reliability.track(saved, detectedAlerts);
    if (evaluation) {
      this.gateway.emitTelemetryUpdate({
        ...this.formatSnapshot(saved),
        ...coolingReadings(dto.sensors),
        gpuAdapters: gpuAdapters(dto.gpu),
        cpuModel: processorModel(dto.host_profile),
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
    let raw: CreateTelemetryDto | undefined;
    try {
      raw = JSON.parse(row.rawPayloadJson);
    } catch {
      // Imported snapshots may have no collector payload.
    }
    return {
      ...this.formatSnapshot(row),
      ...coolingReadings(raw?.sensors),
      gpuAdapters: gpuAdapters(raw?.gpu),
      cpuModel: processorModel(raw?.host_profile),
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

  async getAlertContext(id: number) {
    const alert = await this.alertRepo.findOneBy({ id });
    if (!alert) throw new NotFoundException('Alert not found');
    const time = Number(alert.detectedAtMs);
    const samples = await this.snapshotRepo.find({
      where: { host: alert.host, timestampMs: Between(time - ALERT_CONTEXT_MS, time + ALERT_CONTEXT_MS) },
      order: { timestampMs: 'ASC', id: 'ASC' }, take: 1500,
    });
    const eventSample = alert.component === 'RAM'
      ? await this.snapshotRepo.findOne({
        where: { host: alert.host, timestampMs: time }, order: { id: 'DESC' },
      })
      : null;
    const memory = eventSample ? {
      timestampIso: eventSample.timestampIso,
      usagePct: eventSample.ramUsagePct,
      usedGb: eventSample.ramUsedGb,
      totalGb: eventSample.ramTotalGb,
      processes: getRecordedProcesses(eventSample).sort((a, b) => b.memory_percent - a.memory_percent)
        .slice(0, 5).map((process) => ({
          name: process.name, pid: process.pid, memoryPct: process.memory_percent,
          estimatedGb: eventSample.ramTotalGb > 0
            ? round2(eventSample.ramTotalGb * process.memory_percent / 100) : null,
        })),
    } : null;
    return { alertId: id, fromIso: new Date(time - ALERT_CONTEXT_MS).toISOString(),
      toIso: new Date(time + ALERT_CONTEXT_MS).toISOString(),
      samples: samples.map((row) => this.formatSnapshot(row)), memory };
  }

  async computeSummary(windowType: WindowType = '1m', host?: string, endMs = Date.now() + 1) {
    const resolvedHost = host ?? (await findLatestSnapshot(this.snapshotRepo))?.host;
    if (resolvedHost && (windowType === '1w' || windowType === '1d')) {
      return this.rollUpHours(windowType, resolvedHost, endMs);
    }
    const summary = await this.computeRawSummary(windowType, resolvedHost, endMs);
    return summary instanceof TelemetrySummary ? this.saveSummary(summary) : summary;
  }

  private async saveSummary(summary: TelemetrySummary) {
    const deviceWindowKey = JSON.stringify([summary.host, summary.windowType, summary.windowEndIso]);
    await this.summaryRepo.upsert({ ...summary, deviceWindowKey }, ['deviceWindowKey']);
    return this.summaryRepo.findOneByOrFail({ deviceWindowKey });
  }

  private async rollUpHours(windowType: '1d' | '1w', host: string, endMs: number) {
    const startMs = endMs - WINDOW_DURATION_MS[windowType];
    const hours = (await this.summaryRepo.find({
      where: { host, windowType: '1h', deviceWindowKey: Not(IsNull()),
        windowEndIso: Between(new Date(startMs).toISOString(), new Date(endMs).toISOString()) },
    })).filter((hour) => {
      const start = Date.parse(hour.windowStartIso);
      return start >= startMs && start % HOUR === 0;
    });
    const raw = await this.computeRawSummary(windowType, host, endMs,
      new Set(hours.map((hour) => Date.parse(hour.windowStartIso))));
    if (!hours.length) return raw instanceof TelemetrySummary ? this.saveSummary(raw) : raw;

    const rawSummary = raw instanceof TelemetrySummary ? raw : null;
    const parts = rawSummary ? [...hours, rawSummary] : hours;
    const sum = (value: (part: TelemetrySummary) => number) =>
      parts.reduce((total, part) => total + value(part), 0);
    const count = sum((part) => part.sampleCount);
    const weighted = (value: (part: TelemetrySummary) => number) =>
      round2(sum((part) => value(part) * part.sampleCount) / count);
    const sensorKeys = ['cpuTempAvg', 'ramTempAvg', 'gpuLoadAvg', 'gpuTempAvg', 'gpuVramAvg', 'gpuPowerAvg'] as const;
    const sensorCount = (part: TelemetrySummary, key: typeof sensorKeys[number]) =>
      part.sensorCounts?.[key] ?? (part[key] == null ? 0 : part.sampleCount);
    const sensorCounts = Object.fromEntries(sensorKeys.map((key) =>
      [key, sum((part) => sensorCount(part, key))]));
    const sensorAverages = Object.fromEntries(sensorKeys.map((key) => [key, sensorCounts[key]
      ? round2(sum((part) => (part[key] ?? 0) * sensorCount(part, key)) / sensorCounts[key]) : null]));
    const peak = (value: (part: TelemetrySummary) => number | null) => {
      const values = parts.map(value).filter((entry): entry is number => entry !== null);
      return values.length ? Math.max(...values) : null;
    };
    // Query against the whole range so retained event samples cannot double-count incidents.
    const timeRange = Between(startMs, endMs - 1);
    const errorCount = (await findHardwareEventsInWindow(this.errorRepo, host, startMs, endMs)).length;
    const warningCount = await this.alertRepo.count({ where: { host, detectedAtMs: timeRange, severity: 'WARNING', category: Not('TEST_NOTIFICATION') } });
    const criticalCount = await this.alertRepo.count({ where: { host, detectedAtMs: timeRange, severity: 'CRITICAL' } });
    const cpuAvg = weighted((p) => p.cpuAvg);
    const ramAvg = weighted((p) => p.ramAvg);
    const gpuTempMax = peak((p) => p.gpuTempMax);
    const gpuVramMax = peak((p) => p.gpuVramMax);
    return this.saveSummary(this.summaryRepo.create({
      host, windowType, windowStartIso: new Date(startMs).toISOString(),
      windowEndIso: new Date(endMs).toISOString(), sampleCount: count,
      observedMinutes: sum((p) => p.observedMinutes ?? 0),
      underLoadSampleCount: sum((p) => p.underLoadSampleCount ?? 0),
      cpuAvg, cpuMax: peak((p) => p.cpuMax) ?? 0, cpuP95: null, ramAvg,
      ramMax: peak((p) => p.ramMax) ?? 0,
      cpuTempMax: peak((p) => p.cpuTempMax), gpuTempMax, gpuVramMax,
      gpuLoadMax: peak((p) => p.gpuLoadMax), gpuTempSlopePerMin: null,
      sensorCounts, ...sensorAverages,
      diskReadAvg: weighted((p) => p.diskReadAvg), diskWriteAvg: weighted((p) => p.diskWriteAvg),
      errorCount, warningCount, criticalCount,
      healthScore: this.calculateHealthScore({ cpuAvg, ramAvg, gpuTempMax, gpuVramMax,
        errorCount, warningCount, criticalCount }),
    }));
  }

  private async computeRawSummary(windowType: WindowType, resolvedHost: string | undefined,
                                  endMs: number, excludedHours = new Set<number>()) {
    const windowStartMs = endMs - WINDOW_DURATION_MS[windowType];
    const timeRange = Between(windowStartMs, endMs - 1);

    const rows = resolvedHost ? await this.snapshotRepo.find({
      select: {
        timestampMs: true, cpuUsagePct: true, cpuTempC: true, ramTempC: true, ramUsagePct: true, gpuLoadPct: true,
        gpuTempC: true, gpuVramPct: true, gpuPowerW: true, diskReadMbS: true, diskWriteMbS: true,
      },
      where: { host: resolvedHost, timestampMs: timeRange },
      order: { timestampMs: 'ASC' },
    }) : [];
    const snapshots = rows.filter((row) => !excludedHours.has(Math.floor(Number(row.timestampMs) / HOUR) * HOUR));

    if (!resolvedHost || snapshots.length === 0) {
      return {
        windowType,
        sampleCount: 0,
        message: 'No telemetry samples found in the requested time window.',
      };
    }

    const cpuValues = snapshots.map((s) => s.cpuUsagePct);
    const cpuTemps = snapshots.map((s) => s.cpuTempC).filter((v): v is number => v !== null);
    const ramTemps = snapshots.map(s=>s.ramTempC).filter((v):v is number=>v!=null);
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
      where: { host: resolvedHost, detectedAtMs: timeRange, severity: 'WARNING', category: Not('TEST_NOTIFICATION') },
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

    return this.summaryRepo.create({
      host: resolvedHost,
      windowType,
      windowStartIso: new Date(windowStartMs).toISOString(),
      windowEndIso: new Date(endMs).toISOString(),
      sampleCount: snapshots.length,
      observedMinutes: new Set(snapshots.map(
        (sample) => Math.floor((Number(sample.timestampMs) - windowStartMs) / 60_000),
      )).size,
      underLoadSampleCount: snapshots.filter(isUnderLoad).length,
      cpuAvg: cpuAvgVal,
      cpuMax: maxVal(cpuValues),
      cpuP95: percentile95(cpuValues),
      cpuTempAvg: cpuTemps.length ? avg(cpuTemps) : null,
      ramTempAvg: ramTemps.length ? avg(ramTemps) : null,
      cpuTempMax: cpuTemps.length ? maxVal(cpuTemps) : null,
      sensorCounts: { cpuTempAvg: cpuTemps.length, ramTempAvg:ramTemps.length, gpuLoadAvg: gpuLoads.length,
        gpuTempAvg: gpuTemps.length, gpuVramAvg: gpuVrams.length, gpuPowerAvg: gpuPowers.length },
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
  }

  async getSummaries(windowType: WindowType = '1m', limit = 60, host?: string) {
    const resolvedHost = host ?? (await findLatestSnapshot(this.snapshotRepo))?.host ??
      (await this.summaryRepo.findOne({ where: { windowType }, order: { windowEndIso: 'DESC' } }))?.host;
    if (!resolvedHost) return [];
    return this.summaryRepo.find({
      where: { host: resolvedHost, windowType, deviceWindowKey: Not(IsNull()) },
      order: { windowEndIso: 'DESC', id: 'DESC' },
      take: limit,
    });
  }

  async describePeriod(host:string,request:HistoryRequest,parts:string[],question:string) {
    if(request.error)return request.error;
    const now=Date.now();
    const start=Math.min(...request.periods.map(p=>p.start));
    const end=Math.max(...request.periods.map(p=>p.end));
    if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end||start<now-365*DAY-2*HOUR)
      return 'Son 365 gün içinde geçerli bir dönem seç.';
    // Closed, aligned hours only. At most two partial hours per interval need minute rows.
    const iso=(t:number)=>new Date(t).toISOString();
    const bounds=(type:'1m'|'1h'|'1d',a:number,b:number)=>({
      host, windowType:type,deviceWindowKey:Not(IsNull()),windowEndIso:Between(iso(a+1),iso(b)),
    });
    const points=[start,end,...request.periods.flatMap(p=>[p.start,p.end])];
    if(request.split)points.push(request.split);
    // Prefer compact UTC daily summaries for long reports. Read hours instead
    // where a day is missing or straddles either side of a comparison.
    const daily=end-start>90*DAY ? (await this.summaryRepo.find({
      where:bounds('1d',start,end),order:{windowEndIso:'ASC'}
    })).filter(r=>{
      const t=Date.parse(r.windowStartIso);
      return t>=start && t%DAY===0 && Date.parse(r.windowEndIso)===t+DAY &&
        !points.some(p=>p>t && p<t+DAY);
    }):[];
    const where:ReturnType<typeof bounds>[]=[];
    let cursor=start;
    for(const row of daily){
      const t=Date.parse(row.windowStartIso);
      if(cursor<t)where.push(bounds('1h',cursor,t));
      cursor=t+DAY;
    }
    if(cursor<end)where.push(bounds('1h',cursor,end));
    if(where.length>16){
      daily.length=0;
      where.splice(0,where.length,bounds('1h',start,end));
    }
    const edges=new Set(points.filter(t=>t%HOUR && t>=now-7*DAY).map(t=>Math.floor(t/HOUR)*HOUR));
    for(const edge of edges)where.push(bounds('1m',edge,edge+HOUR));
    const [rows,events]=await Promise.all([
      where.length ? this.summaryRepo.find({where,select:{
        windowType:true,windowStartIso:true,windowEndIso:true,sampleCount:true,sensorCounts:true,
        cpuTempAvg:true,cpuTempMax:true,cpuAvg:true,cpuMax:true,ramAvg:true,ramMax:true,
        gpuTempAvg:true,gpuTempMax:true,gpuLoadAvg:true,gpuLoadMax:true,gpuPowerAvg:true,
        diskReadAvg:true,diskWriteAvg:true,
      },order:{windowEndIso:'ASC'}}) : [],
      Promise.all(request.periods.map(async p=>{
        const window={host,occurredAtMs:Between(p.start,p.end-1)};
        const groups=await this.errorRepo.createQueryBuilder('e').select('e.source','source')
          .addSelect('e.eventId','eventId').addSelect('COUNT(*)','total').where(window)
          .groupBy('e.source').addGroupBy('e.eventId').getRawMany<{source:string;eventId:number;total:string}>();
        return groups.map(g=>({source:g.source,eventId:Number(g.eventId),total:Number(g.total)}));
      })),
    ]);
    const selected=rows.filter(r=>{
      const t=Date.parse(r.windowStartIso),size=r.windowType==='1h'?HOUR:60000;
      return t%size===0 && Date.parse(r.windowEndIso)===t+size &&
        (r.windowType==='1m' || !edges.has(t));
    });
    return periodReport(request,parts,daily.length?daily.concat(selected).sort((a,b)=>a.windowEndIso.localeCompare(b.windowEndIso)):selected,events,question);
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

  async getPersonalProfile(host?: string, end = Date.now()) {
    const latest = await this.snapshotRepo.findOne({
      where: { ...(host ? {host} : {}), timestampMs: LessThan(end+1) },
      order: { timestampMs:'DESC',id:'DESC' },
    });
    const device = host || latest?.host;
    if (!device) return { ...personalProfile([],end), fusion:null };
    const [hours,minutes,windows,events,reports] = await Promise.all([
      this.getSummaries('1h',800,device),
      this.summaryRepo.find({ where:{host:device,windowType:'1m',deviceWindowKey:Not(IsNull()),
        windowEndIso:Between(new Date(end-7*DAY).toISOString(),new Date(end).toISOString())},
        order:{windowEndIso:'DESC'},take:1440 }),
      this.coolingRepo.find({where:{host:device,endMs:Between(end-COOLING_HISTORY,end)}}),
      findHardwareEventsInWindow(this.errorRepo,device,end-90*DAY,end+1),
      this.reliability.recentReports(device,end),
    ]);
    let raw:CreateTelemetryDto | null = null;
    try { if (latest) raw=JSON.parse(latest.rawPayloadJson); } catch { /* keep missing device keys */ }
    const {profile,...fusion}=personalFusion({host:device,end,windows,events,reports,
      summaries:[...hours,...minutes],devices:{CPU:raw && deviceKey(raw,'CPU'),GPU:raw && deviceKey(raw,'GPU')}});
    return {...profile,fusion,text:profile.text+'\n'+fusion.text};
  }

  async notifyPersonal(host:string,end:number) {
    if (!isLiveTelemetry(end)) return;
    const {fusion}=await this.getPersonalProfile(host,end);
    if (!fusion?.warning) return;
    for (const f of fusion.findings.filter(item=>item.warning)) {
      const category='PERSONAL_PATTERN';
      if (await this.alertRepo.existsBy({host,category,component:f.component,
        detectedAtMs:MoreThanOrEqual(end-DAY+1)})) continue;
      const model=fusion.models.find(m=>m.part===f.component);
      const alert=await this.alertRepo.save(this.alertRepo.create({host,category,component:f.component,
        severity:'WARNING',detectedAtMs:end,detectedAtIso:new Date(end).toISOString(),
        title:'Birlikte incelenmesi gereken bulgular · '+f.component,
        description:[f.text,model?.text,fusion.context,'Bu bulgular kesin arıza tanısı değildir.'].filter(Boolean).join(' '),
        confidence:0,metricsJson:JSON.stringify({observationOnly:true,device:f.device,model})}));
      this.gateway.emitAlert({...alert,timestampIso:alert.detectedAtIso});
    }
  }

  async getCoolingProfile(host?: string, end = Date.now()) {
    const latest = await this.snapshotRepo.findOne({
      where: { ...(host ? { host } : {}), timestampMs: LessThan(end + 1) },
      order: { timestampMs: 'DESC', id: 'DESC' },
    });
    if (!latest) return [];
    let raw: CreateTelemetryDto;
    try { raw = JSON.parse(latest.rawPayloadJson); } catch { return []; }
    const windows = await this.coolingRepo.find({
      where: { host: latest.host, endMs: Between(end - COOLING_HISTORY, end) },
    });
    const history = windows.flatMap(w => w.points.map(p => ({ ...p, time: Number(w.endMs) })));
    return (['CPU', 'GPU'] as const).map(part => compareCooling(history, part, deviceKey(raw, part), end));
  }

  // Only persist aggregates. Never turn recovered historical measurements into live alarms.
  async updateCooling(host: string, start: number, end: number, notify = false) {
    const samples = await this.snapshotRepo.find({
      select: { timestampMs: true, rawPayloadJson: true },
      where: { host, timestampMs: Between(start, end - 1) },
    });
    const grouped = new Map<number, ReturnType<typeof observations>>();
    for (const row of samples) {
      const time = Number(row.timestampMs);
      const boundary = (Math.floor(time / COOLING_INTERVAL) + 1) * COOLING_INTERVAL;
      if (boundary > end || boundary - COOLING_INTERVAL < start) continue;
      if (!grouped.has(boundary)) grouped.set(boundary, []);
      let raw: CreateTelemetryDto;
      try { raw = JSON.parse(row.rawPayloadJson); } catch { continue; }
      if (raw) grouped.get(boundary)!.push(...observations(raw, time, coolingReadings(raw.sensors)));
    }
    const batch = [...grouped].map(([endMs, group]) => ({ host, endMs, points: summarizeCooling(group, endMs) }));
    if (!batch.length) return;
    await this.coolingRepo.upsert(batch, ['host', 'endMs']);
    if (!notify || !batch.some(w => w.endMs === end && w.points.length)) return;
    for (const result of await this.getCoolingProfile(host, end)) {
      if (!('heat' in result) || result.status !== 'warning' || result.lastWindowMs !== end) continue;
      if (await this.alertRepo.existsBy({ host, category: 'COOLING_DRIFT', component: result.part,
        detectedAtMs: MoreThanOrEqual(end - DAY + 1) })) continue;
      const alert = await this.alertRepo.save(this.alertRepo.create({
        host, category: 'COOLING_DRIFT', component: result.part, severity: 'WARNING',
        detectedAtMs: end, detectedAtIso: new Date(end).toISOString(),
        title: result.heat ? 'Benzer güçte sıcaklık yükseldi' : 'Benzer fan yüzdesinde devir düştü',
        description: result.text, confidence: 1, metricsJson: JSON.stringify(result),
      }));
      this.gateway.emitAlert({ ...alert, timestampIso: alert.detectedAtIso });
    }
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async handleScheduledSummarization(): Promise<void> {
    try {
      const minute = Math.floor(Date.now() / 60_000) * 60_000;
      await this.summarizeDevices('1m', minute);
      await this.reliability.settle(minute);
      if (minute % COOLING_INTERVAL === 0) {
        const hosts = await this.snapshotRepo.createQueryBuilder('s').select('s.host', 'host').distinct(true)
          .where({ timestampMs: Between(minute - COOLING_INTERVAL, minute - 1) }).getRawMany<{ host: string }>();
        for (const { host } of hosts) {
          await this.updateCooling(host, minute - COOLING_INTERVAL, minute, true);
          try { await this.notifyPersonal(host,minute); }
          catch (e) { this.logger.warn('Personal profile skipped: '+String(e)); }
        }
      }
      const hour = Math.floor(minute / HOUR) * HOUR;
      if (hour !== this.maintenanceHour) await this.runRetention(hour, minute);
    } catch (err) {
      this.logger.warn(`Scheduled 1m summarization skipped: ${String(err)}`);
    }
  }

  async runRetention(closedHour: number, closedMinute: number) {
    if (this.maintenanceRunning) return;
    this.maintenanceRunning = true;
    try {
      const weekCutoff = closedMinute - 7 * DAY;
      const historyCutoff = closedMinute - 90 * DAY;
      const archiveCutoff = closedMinute - 365 * DAY;
      const rows = await this.snapshotRepo.find({
        select: { host: true, timestampMs: true },
        where: { timestampMs: Between(historyCutoff, closedMinute - 1) },
      });
      const stored = new Set((await this.summaryRepo.find({
        select: { deviceWindowKey: true }, where: { deviceWindowKey: Not(IsNull()),
          windowEndIso: MoreThanOrEqual(new Date(historyCutoff - DAY).toISOString()) },
      })).map((summary) => summary.deviceWindowKey));
      const hosts = new Set(rows.map((row) => row.host));
      const windows = new Map<string, [WindowType, string, number]>();
      const addWindow = (type: WindowType, host: string, end: number) => {
        const key = JSON.stringify([host, type, new Date(end).toISOString()]);
        if (!stored.has(key)) windows.set(key, [type, host, end]);
      };
      for (const { host, timestampMs } of rows) {
        const time = Number(timestampMs);
        if (time >= weekCutoff) addWindow('1m', host, (Math.floor(time / 60_000) + 1) * 60_000);
        if (time < closedHour) addWindow('1h', host, (Math.floor(time / HOUR) + 1) * HOUR);
      }
      for (const [type, host, end] of windows.values()) await this.computeSummary(type, host, end);
      const hours = await this.summaryRepo.find({
        select: { host: true, windowStartIso: true },
        where: { windowType: '1h', deviceWindowKey: Not(IsNull()),
          windowEndIso: MoreThanOrEqual(new Date(historyCutoff - DAY).toISOString()) },
      });
      windows.clear();
      for (const hour of hours) {
        const start = Date.parse(hour.windowStartIso);
        if (start % HOUR !== 0 || start < historyCutoff - DAY) continue;
        const dayEnd = (Math.floor(start / DAY) + 1) * DAY;
        if (dayEnd <= closedHour && dayEnd >= historyCutoff) addWindow('1d', hour.host, dayEnd);
        if (start >= weekCutoff) hosts.add(hour.host);
      }
      for (const [type, host, end] of windows.values()) await this.computeSummary(type, host, end);
      for (const host of hosts) await this.computeSummary('1w', host, closedHour);

      // Fill missed five-minute windows before the raw records expire. Older alert-only
      // fragments would bias the reference, so restrict recovery to the last day.
      const coolingEnd = Math.floor(closedMinute / COOLING_INTERVAL) * COOLING_INTERVAL;
      const done = new Set((await this.coolingRepo.find({
        select: { host: true, endMs: true }, where: { endMs: MoreThanOrEqual(coolingEnd - DAY) },
      })).map(w => JSON.stringify([w.host, Number(w.endMs)])));
      const missing = new Map<string, [string, number]>();
      for (const row of rows) {
        const time = Number(row.timestampMs);
        if (time < coolingEnd - DAY || time >= coolingEnd) continue;
        const boundary = (Math.floor(time / COOLING_INTERVAL) + 1) * COOLING_INTERVAL;
        if (done.has(JSON.stringify([row.host, boundary]))) continue;
        const hour = Math.floor(time / HOUR) * HOUR;
        missing.set(JSON.stringify([row.host, hour]), [row.host, hour]);
      }
      for (const [host, hour] of missing.values()) {
        await this.updateCooling(host, Math.max(hour, coolingEnd - DAY), Math.min(hour + HOUR, coolingEnd));
      }
      await this.coolingRepo.delete({ endMs: LessThan(closedMinute - COOLING_HISTORY) });
      await this.pruneRaw(closedMinute);
      for (const [type, cutoff] of [['1m', weekCutoff], ['5m', weekCutoff], ['1h', archiveCutoff],
        ['1d', archiveCutoff], ['1w', historyCutoff]] as const) {
        await this.summaryRepo.delete({ windowType: type, windowEndIso: LessThan(new Date(cutoff).toISOString()) });
      }
      if (this.snapshotRepo.manager.connection.options.type === 'sqljs') {
        const [{ page_count }] = await this.snapshotRepo.query('PRAGMA page_count');
        const [{ freelist_count }] = await this.snapshotRepo.query('PRAGMA freelist_count');
        if (freelist_count >= 256 && freelist_count >= page_count / 4) await this.snapshotRepo.query('VACUUM');
      }
      this.maintenanceHour = closedHour;
    } finally {
      this.maintenanceRunning = false;
    }
  }

  private async pruneRaw(closedMinute: number) {
    await this.snapshotRepo.createQueryBuilder().delete()
      .where('"timestampMs" < :cutoff', { cutoff: closedMinute - DAY })
      .andWhere(`("timestampMs" < :evidenceCutoff OR NOT EXISTS (SELECT 1 FROM "anomaly_alerts" alert
        WHERE alert."host" = "telemetry_snapshots"."host"
        AND alert."severity" IN ('WARNING', 'CRITICAL')
        AND alert."category" <> 'TEST_NOTIFICATION'
        AND alert."detectedAtMs" BETWEEN "telemetry_snapshots"."timestampMs" - :context
          AND "telemetry_snapshots"."timestampMs" + :context))`,
        { context: ALERT_CONTEXT_MS, evidenceCutoff: closedMinute - 90 * DAY })
      .execute();
  }

  private async summarizeDevices(windowType: WindowType, endMs: number) {
    const hosts = await this.snapshotRepo.createQueryBuilder('sample')
      .select('sample.host', 'host').distinct(true)
      .where({ timestampMs: Between(endMs - WINDOW_DURATION_MS[windowType], endMs - 1) })
      .getRawMany<{ host: string }>();

    for (const { host } of hosts) {
      const summary = await this.computeSummary(windowType, host, endMs);
      if (windowType === '1m' && summary instanceof TelemetrySummary &&
          ((summary.cpuTempAvg ?? 0) >= heatThresholds.CPU || (summary.gpuTempAvg ?? 0) >= heatThresholds.GPU)) {
        await this.checkRepeatedHeat(host, endMs);
      }
    }
  }

  private async checkRepeatedHeat(host: string, endMs: number) {
    const minutes = await this.getSummaries('1m', 7 * 24 * 60, host);
    for (const p of heatPatterns(minutes, endMs)) {
      if (p.repeated < 3 || !p.latestHot) continue;
      if (await this.alertRepo.existsBy({ host, category: 'REPEATED_HEAT', component: p.key,
        detectedAtMs: MoreThanOrEqual(endMs - DAY) })) continue;
      const alert = await this.alertRepo.save(this.alertRepo.create({
        host, category: 'REPEATED_HEAT', component: p.key, severity: 'WARNING',
        detectedAtMs: endMs, detectedAtIso: new Date(endMs).toISOString(),
        title: `${p.name} sıcaklığı son 7 günde tekrar tekrar yükseldi`,
        description: p.text + ' ' + heatAdvice,
        // Direct observation of the rule, not a probability of hardware failure.
        confidence: 1, metricsJson: JSON.stringify({ days: p.repeated, thresholdC: p.threshold }),
      }));
      this.gateway.emitAlert({ ...alert, timestampIso: alert.detectedAtIso });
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
      ramTempC: row.ramTempC,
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
