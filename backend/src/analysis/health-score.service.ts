import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import { HardwareErrorEvent } from '../telemetry/entities/hardware-error-event.entity';
import { TelemetrySnapshot } from '../telemetry/entities/telemetry-snapshot.entity';
import { AnomalyAlert } from './entities/anomaly-alert.entity';
import {
  linearSlopePerMin,
  parseRawExtras,
  pearsonCorrelation,
  round2,
} from './math.util';

const COMPONENT_WEIGHTS = {
  cpu: 0.2,
  gpu: 0.3,
  ram: 0.2,
  disk: 0.15,
  stability: 0.15,
} as const;

@Injectable()
export class HealthScoreService {
  constructor(
    @InjectRepository(TelemetrySnapshot)
    private readonly snapshotRepo: Repository<TelemetrySnapshot>,
    @InjectRepository(AnomalyAlert)
    private readonly alertRepo: Repository<AnomalyAlert>,
    @InjectRepository(HardwareErrorEvent)
    private readonly errorRepo: Repository<HardwareErrorEvent>,
  ) {}

  async getHealthScore(host?: string, minutes = 15) {
    const nowMs = Date.now();
    const cutoffMs = nowMs - minutes * 60_000;

    const snapshots = await this.snapshotRepo.find({
      where: host
        ? { host, timestampMs: MoreThanOrEqual(cutoffMs) }
        : { timestampMs: MoreThanOrEqual(cutoffMs) },
      order: { timestampMs: 'ASC', id: 'ASC' },
    });

    const resolvedHost =
      host || (snapshots.length ? snapshots[snapshots.length - 1].host : 'localhost');

    const activeAlerts = await this.alertRepo.find({
      where: {
        host: resolvedHost,
        acknowledged: 0,
        detectedAtMs: MoreThanOrEqual(cutoffMs),
      },
      order: { id: 'DESC' },
    });

    const recentErrors = await this.errorRepo.find({
      where: { host: resolvedHost },
      order: { id: 'DESC' },
      take: 20,
    });

    const windowErrors = recentErrors.filter((e) => {
      const ms = Date.parse(e.occurredAtIso);
      return Number.isFinite(ms) && ms >= cutoffMs;
    });

    if (snapshots.length === 0) {
      return {
        host: resolvedHost,
        timestampIso: new Date(nowMs).toISOString(),
        sampleCount: 0,
        score: 100,
        status: 'HEALTHY',
        weights: COMPONENT_WEIGHTS,
        components: { cpu: 100, gpu: 100, ram: 100, disk: 100, stability: 100 },
        correlations: {
          gpuLoad_vs_gpuTemp: null,
          gpuTemp_vs_gpuClock: null,
          gpuTemp_vs_gpuPower: null,
          cpuUsage_vs_ramUsage: null,
        },
        trends: {
          gpuTempSlopePerMin: null,
          ramSlopePerMin: null,
          vramSlopePerMin: null,
        },
        activeAlertCount: activeAlerts.length,
        recentErrorCount: windowErrors.length,
      };
    }

    const latest = snapshots[snapshots.length - 1];
    const cpuAvg =
      snapshots.reduce((s, r) => s + r.cpuUsagePct, 0) / snapshots.length;
    const ramAvg =
      snapshots.reduce((s, r) => s + r.ramUsagePct, 0) / snapshots.length;

    const gpuTempSlope = linearSlopePerMin(
      snapshots
        .filter((s): s is TelemetrySnapshot & { gpuTempC: number } => s.gpuTempC !== null)
        .map((s) => ({ tMs: Number(s.timestampMs), val: s.gpuTempC })),
    );
    const ramSlope = linearSlopePerMin(
      snapshots.map((s) => ({ tMs: Number(s.timestampMs), val: s.ramUsagePct })),
    );
    const vramSlope = linearSlopePerMin(
      snapshots
        .filter((s): s is TelemetrySnapshot & { gpuVramPct: number } => s.gpuVramPct !== null)
        .map((s) => ({ tMs: Number(s.timestampMs), val: s.gpuVramPct })),
    );

    const alertPenalty = (comp: string) =>
      activeAlerts
        .filter((a) => a.component === comp)
        .reduce((p, a) => p + (a.severity === 'CRITICAL' ? 18 : 8), 0);

    // Component sub-scores (0 - 100)
    let cpuScore = 100;
    if (cpuAvg > 80) cpuScore -= (cpuAvg - 80) * 1.4;
    if (latest.cpuUsagePct > 90) cpuScore -= (latest.cpuUsagePct - 90) * 1.2;
    cpuScore -= alertPenalty('CPU');

    let gpuScore = 100;
    if (latest.gpuTempC !== null && latest.gpuTempC > 72) {
      gpuScore -= (latest.gpuTempC - 72) * 2.0;
    }
    if (gpuTempSlope !== null && gpuTempSlope > 2.0) {
      gpuScore -= Math.min(20, gpuTempSlope * 2.5);
    }
    if (latest.gpuVramPct !== null && latest.gpuVramPct > 80) {
      gpuScore -= (latest.gpuVramPct - 80) * 1.3;
    }
    gpuScore -= alertPenalty('GPU');

    const latestExtras = parseRawExtras(latest.rawPayloadJson);
    let ramScore = 100;
    if (ramAvg > 80) ramScore -= (ramAvg - 80) * 1.4;
    if (ramSlope !== null && ramSlope > 1.2) {
      ramScore -= Math.min(20, ramSlope * 3.0);
    }
    if (latestExtras.swapPct > 25) {
      ramScore -= (latestExtras.swapPct - 25) * 0.4;
    }
    ramScore -= alertPenalty('RAM');

    let diskScore = 100;
    if (latest.diskMaxUsagePct > 85) {
      diskScore -= (latest.diskMaxUsagePct - 85) * 1.5;
    }
    const diskThroughput = latest.diskReadMbS + latest.diskWriteMbS;
    if (diskThroughput > 250) {
      diskScore -= Math.min(25, (diskThroughput - 250) * 0.08);
    }
    diskScore -= alertPenalty('DISK');

    let stabilityScore = 100;
    for (const err of windowErrors) {
      stabilityScore -= err.eventType === 'Error' || err.eventId === 18 ? 25 : 10;
    }
    stabilityScore -= alertPenalty('SYSTEM');

    const clamp = (v: number) => round2(Math.max(0, Math.min(100, v)));
    const components = {
      cpu: clamp(cpuScore),
      gpu: clamp(gpuScore),
      ram: clamp(ramScore),
      disk: clamp(diskScore),
      stability: clamp(stabilityScore),
    };

    const score = round2(
      COMPONENT_WEIGHTS.cpu * components.cpu +
        COMPONENT_WEIGHTS.gpu * components.gpu +
        COMPONENT_WEIGHTS.ram * components.ram +
        COMPONENT_WEIGHTS.disk * components.disk +
        COMPONENT_WEIGHTS.stability * components.stability,
    );

    const status =
      score >= 80 ? 'HEALTHY' : score >= 55 ? 'DEGRADED' : 'CRITICAL';

    // Multivariate Pearson correlations
    const gpuLoadTempPairs = snapshots.filter(
      (s) => s.gpuLoadPct !== null && s.gpuTempC !== null,
    );
    const gpuTempPowerPairs = snapshots.filter(
      (s) => s.gpuTempC !== null && s.gpuPowerW !== null,
    );
    const gpuTempClockPairs = snapshots
      .map((s) => ({
        temp: s.gpuTempC,
        clock: parseRawExtras(s.rawPayloadJson).gpuClockMhz,
      }))
      .filter((p): p is { temp: number; clock: number } => p.temp !== null && p.clock !== null);

    return {
      host: resolvedHost,
      timestampIso: latest.timestampIso,
      sampleCount: snapshots.length,
      score,
      status,
      weights: COMPONENT_WEIGHTS,
      components,
      correlations: {
        gpuLoad_vs_gpuTemp: pearsonCorrelation(
          gpuLoadTempPairs.map((s) => s.gpuLoadPct as number),
          gpuLoadTempPairs.map((s) => s.gpuTempC as number),
        ),
        gpuTemp_vs_gpuClock: pearsonCorrelation(
          gpuTempClockPairs.map((p) => p.temp),
          gpuTempClockPairs.map((p) => p.clock),
        ),
        gpuTemp_vs_gpuPower: pearsonCorrelation(
          gpuTempPowerPairs.map((s) => s.gpuTempC as number),
          gpuTempPowerPairs.map((s) => s.gpuPowerW as number),
        ),
        cpuUsage_vs_ramUsage: pearsonCorrelation(
          snapshots.map((s) => s.cpuUsagePct),
          snapshots.map((s) => s.ramUsagePct),
        ),
      },
      trends: {
        gpuTempSlopePerMin: gpuTempSlope,
        ramSlopePerMin: ramSlope,
        vramSlopePerMin: vramSlope,
      },
      activeAlertCount: activeAlerts.length,
      recentErrorCount: windowErrors.length,
    };
  }
}
