import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, LessThan, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { CreateTelemetryDto } from '../telemetry/dto/create-telemetry.dto';
import { HardwareErrorEvent } from '../telemetry/entities/hardware-error-event.entity';
import { findHardwareEventsInWindow } from '../telemetry/hardware-events';
import { TelemetrySnapshot } from '../telemetry/entities/telemetry-snapshot.entity';
import {
  AnomalyAlert,
  AnomalyCategory,
  AnomalySeverity,
  HardwareComponent,
} from './entities/anomaly-alert.entity';
import { linearSlopePerMin, meanStd, parseRawExtras, round2 } from './math.util';
import { CONFIRMATION_SAMPLES, describeWorkload, MAX_SAMPLE_GAP_MS, sameWorkload } from './workload';
import { sustainedProcessMemoryGrowth } from './memory-trend';

interface CandidateAlert {
  category: AnomalyCategory;
  severity: AnomalySeverity;
  component: HardwareComponent;
  title: string;
  description: string;
  confidence: number;
  metrics: Record<string, unknown>;
}

const ALERT_COOLDOWN_MS = 30_000;
const RECENT_SAMPLE_LIMIT = 20;
const GPU_TREND_MIN_TEMP_C = 78;
const GPU_SUSTAINED_HIGH_TEMP_C = 82;
const GPU_TREND_CONFIRMATION_MS = 20_000;
const GPU_HIGH_TEMP_CONFIRMATION_MS = 30_000;

function sustainedGpuTemperatureMs(window: TelemetrySnapshot[], minimumTempC: number) {
  const latest = window[window.length - 1];
  let start = Number(latest.timestampMs);
  for (let i = window.length - 1; i >= 0; i--) {
    const sample = window[i];
    if (sample.gpuTempC === null || sample.gpuTempC < minimumTempC || sample.gpuName !== latest.gpuName) break;
    start = Number(sample.timestampMs);
  }
  return Number(latest.timestampMs) - start;
}

@Injectable()
export class AnomalyDetectorService {
  constructor(
    @InjectRepository(AnomalyAlert)
    private readonly alertRepo: Repository<AnomalyAlert>,
    @InjectRepository(TelemetrySnapshot)
    private readonly snapshotRepo: Repository<TelemetrySnapshot>,
    @InjectRepository(HardwareErrorEvent)
    private readonly errorRepo: Repository<HardwareErrorEvent>,
  ) {}

  async getRecentWindow(snapshot: TelemetrySnapshot, durationMs = 120_000, limit = RECENT_SAMPLE_LIMIT) {
    const timestampMs = Number(snapshot.timestampMs);
    const recentDesc = await this.snapshotRepo.find({
      where: { host: snapshot.host, timestampMs: Between(timestampMs - durationMs, timestampMs) },
      order: { timestampMs: 'DESC', id: 'DESC' },
      take: limit,
    });
    const window = [snapshot];
    for (const sample of recentDesc) {
      if (Number(sample.timestampMs) === timestampMs && sample.id >= snapshot.id) continue;
      const gapMs = Number(window[window.length - 1].timestampMs) - Number(sample.timestampMs);
      if (gapMs === 0) continue;
      if (gapMs > MAX_SAMPLE_GAP_MS) break;
      window.push(sample);
    }
    return window.reverse();
  }

  async evaluateSnapshot(snapshot: TelemetrySnapshot, dto?: CreateTelemetryDto) {
    const window = await this.getRecentWindow(snapshot);
    const workloadState = describeWorkload(window);
    const stableWorkload = workloadState !== 'TRANSITION' && workloadState !== 'INSUFFICIENT_DATA';

    const extras = parseRawExtras(snapshot.rawPayloadJson);
    const candidates: CandidateAlert[] = [];

    await this.checkThermalThrottling(snapshot, window, extras.gpuClockMhz, stableWorkload, candidates);
    this.checkVramBottleneck(snapshot, window, stableWorkload, candidates);
    const memoryWindow = snapshot.ramUsagePct >= 72
      ? await this.getRecentWindow(snapshot, 300_000, 1501) : window;
    this.checkRamLeak(snapshot, memoryWindow, extras.swapPct, stableWorkload, candidates);
    this.checkDiskDegradation(snapshot, window, extras.readIops, extras.writeIops, candidates);
    await this.checkWheaErrors(snapshot, dto, candidates);
    if (stableWorkload) this.checkMultivariateZScore(snapshot, window, candidates);

    const nowMs = Number(snapshot.timestampMs) || Date.now();
    const persisted: AnomalyAlert[] = [];

    for (const candidate of candidates) {
      const duplicate = await this.alertRepo.findOne({
        where: {
          host: snapshot.host,
          category: candidate.category,
          severity: candidate.severity,
          detectedAtMs: Between(nowMs - ALERT_COOLDOWN_MS, nowMs),
        },
        order: { id: 'DESC' },
      });

      if (duplicate) {
        continue;
      }

      const saved = await this.alertRepo.save(
        this.alertRepo.create({
          host: snapshot.host,
          detectedAtIso: snapshot.timestampIso,
          detectedAtMs: nowMs,
          category: candidate.category,
          severity: candidate.severity,
          component: candidate.component,
          title: candidate.title,
          description: candidate.description,
          confidence: candidate.confidence,
          metricsJson: JSON.stringify(candidate.metrics),
          acknowledged: 0,
        }),
      );
      persisted.push(saved);
    }

    return { alerts: persisted, workloadState };
  }

  private async checkThermalThrottling(
    snapshot: TelemetrySnapshot,
    window: TelemetrySnapshot[],
    currentClockMhz: number | null,
    stableWorkload: boolean,
    out: CandidateAlert[],
  ): Promise<void> {
    const gpuTemp = snapshot.gpuTempC;
    if (gpuTemp === null) return;

    const comparable = window.filter((s) => sameWorkload(s, snapshot));
    const tempPoints = comparable
      .filter((s): s is TelemetrySnapshot & { gpuTempC: number } => s.gpuTempC !== null)
      .map((s) => ({ tMs: Number(s.timestampMs), val: s.gpuTempC }));
    const tempSlope = linearSlopePerMin(tempPoints);

    const clocks = comparable
      .map((s) => parseRawExtras(s.rawPayloadJson).gpuClockMhz)
      .filter((c): c is number => c !== null && c > 0);
    const peakClock = clocks.length ? Math.max(...clocks) : null;
    const clockDropPct =
      peakClock && currentClockMhz
        ? round2(((peakClock - currentClockMhz) / peakClock) * 100)
        : 0;

    const gpuLoad = snapshot.gpuLoadPct ?? 0;

    const recent = window.slice(-CONFIRMATION_SAMPLES);
    const fanStoppedUnderLoad = recent.length === CONFIRMATION_SAMPLES && recent.every(
      (s) => (s.gpuTempC ?? 0) >= 75 && (s.gpuLoadPct ?? 0) >= 50 && s.gpuFanPct === 0,
    );
    if (snapshot.gpuFanPct === 0 && (gpuTemp >= 86 || fanStoppedUnderLoad)) {
      out.push({
        category: 'GPU_FAN_FAILURE',
        severity: 'CRITICAL',
        component: 'GPU',
        title: 'Kritik GPU Fan Durması / Soğutma Arızası Riski',
        description: `GPU sıcaklığı ${gpuTemp}°C seviyesine yükselmişken fan hızı %0 görünüyor. Soğutma fanı sıkışmış, kablosu çıkmış veya fan kontrolcüsü arızalı olabilir.`,
        confidence: 0.95,
        metrics: {
          gpuTempC: gpuTemp,
          gpuFanPct: snapshot.gpuFanPct,
          gpuLoadPct: gpuLoad,
        },
      });
    }

    const clockDropUnderLoad = stableWorkload && gpuTemp >= 80 && gpuLoad >= 85 && clockDropPct >= 15;
    if (gpuTemp >= 86 || clockDropUnderLoad) {
      out.push({
        category: 'THERMAL_THROTTLING',
        severity: 'CRITICAL',
        component: 'GPU',
        title: clockDropUnderLoad ? 'GPU Yük Altında Saat Hızı Düşüşü' : 'Kritik GPU Sıcaklığı',
        description: `GPU sıcaklığı ${gpuTemp}°C seviyesine ulaştı${
          clockDropUnderLoad
            ? ` ve çekirdek saat hızı zirve değere göre %${clockDropPct} düştü`
            : ''
        }. Performans kaybı ve donanım yorulması riski yüksek.`,
        confidence: 0.94,
        metrics: {
          gpuTempC: gpuTemp,
          gpuLoadPct: gpuLoad,
          gpuClockMhz: currentClockMhz,
          clockDropPct,
          tempSlopePerMin: tempSlope,
        },
      });
      return;
    }

    if (gpuTemp < GPU_TREND_MIN_TEMP_C) return;
    // Faster collectors can fill the normal sample window before the confirmation interval has elapsed.
    const thermalWindow = window.length >= RECENT_SAMPLE_LIMIT &&
      Number(snapshot.timestampMs) - Number(window[0].timestampMs) < GPU_HIGH_TEMP_CONFIRMATION_MS
      ? await this.getRecentWindow(snapshot, GPU_HIGH_TEMP_CONFIRMATION_MS, 1501) : window;
    const highDurationMs = sustainedGpuTemperatureMs(thermalWindow, GPU_SUSTAINED_HIGH_TEMP_C);
    const trendDurationMs = sustainedGpuTemperatureMs(thermalWindow, GPU_TREND_MIN_TEMP_C);
    const sustainedHigh = highDurationMs >= GPU_HIGH_TEMP_CONFIRMATION_MS;
    const risingUnderLoad = stableWorkload && gpuLoad >= 65 && comparable.length >= 5 &&
      trendDurationMs >= GPU_TREND_CONFIRMATION_MS && tempSlope !== null && tempSlope >= 2.5;
    if (sustainedHigh || risingUnderLoad) {
      const durationSeconds = Math.floor((sustainedHigh ? highDurationMs : trendDurationMs) / 1000);
      out.push({
        category: 'THERMAL_THROTTLING',
        severity: 'WARNING',
        component: 'GPU',
        title: sustainedHigh ? 'Uzun Süren Yüksek GPU Sıcaklığı' : 'Erken Uyarı: GPU Sıcaklık Artış Trendi',
        description: sustainedHigh
          ? `GPU sıcaklığı son ${durationSeconds} saniyedir ${GPU_SUSTAINED_HIGH_TEMP_C}°C veya üzerinde. Son ölçüm ${gpuTemp}°C.`
          : `GPU sıcaklığı son ${durationSeconds} saniyedir ${GPU_TREND_MIN_TEMP_C}°C veya üzerinde ve benzer yükte dakikada ${tempSlope}°C artış gösteriyor. Son ölçüm ${gpuTemp}°C.`,
        confidence: 0.84,
        metrics: {
          gpuTempC: gpuTemp,
          gpuLoadPct: gpuLoad,
          tempSlopePerMin: tempSlope,
          durationSeconds,
        },
      });
    }
  }

  private checkVramBottleneck(
    snapshot: TelemetrySnapshot,
    window: TelemetrySnapshot[],
    stableWorkload: boolean,
    out: CandidateAlert[],
  ): void {
    const vram = snapshot.gpuVramPct;
    if (vram === null) return;

    const vramPoints = window.filter((s) => sameWorkload(s, snapshot))
      .filter((s): s is TelemetrySnapshot & { gpuVramPct: number } => s.gpuVramPct !== null)
      .map((s) => ({ tMs: Number(s.timestampMs), val: s.gpuVramPct }));
    const vramSlope = linearSlopePerMin(vramPoints);

    const recent = window.slice(-CONFIRMATION_SAMPLES);
    if (recent.length < CONFIRMATION_SAMPLES) return;
    if (recent.every((s) => (s.gpuVramPct ?? 0) >= 95)) {
      out.push({
        category: 'VRAM_BOTTLENECK',
        severity: 'CRITICAL',
        component: 'GPU',
        title: 'Kritik GPU VRAM Darboğazı',
        description: `GPU bellek (VRAM) doluluğu %${vram} seviyesinde; sistem belleğine taşma ve kare hızı düşüşü beklenir.`,
        confidence: 0.92,
        metrics: { gpuVramPct: vram, vramSlopePerMin: vramSlope },
      });
    } else if (recent.every((s) => (s.gpuVramPct ?? 0) >= 85) ||
               (stableWorkload && vram >= 75 && vramSlope !== null && vramSlope >= 3.0)) {
      out.push({
        category: 'VRAM_BOTTLENECK',
        severity: 'WARNING',
        component: 'GPU',
        title: 'Yüksek GPU VRAM Kullanımı / Artış Trendi',
        description: `GPU VRAM kullanımı %${vram}${
          vramSlope !== null ? ` (eğim: ${vramSlope}%/dk)` : ''
        }.`,
        confidence: 0.85,
        metrics: { gpuVramPct: vram, vramSlopePerMin: vramSlope },
      });
    }
  }

  private checkRamLeak(
    snapshot: TelemetrySnapshot,
    window: TelemetrySnapshot[],
    swapPct: number,
    stableWorkload: boolean,
    out: CandidateAlert[],
  ): void {
    const ram = snapshot.ramUsagePct;
    const ramPoints = window.filter((s) => sameWorkload(s, snapshot)).map((s) => ({
      tMs: Number(s.timestampMs),
      val: s.ramUsagePct,
    }));
    const ramSlope = linearSlopePerMin(ramPoints);

    const recent = window.slice(-CONFIRMATION_SAMPLES);
    if (recent.length === CONFIRMATION_SAMPLES && recent.every((s) =>
      s.ramUsagePct >= 92 || (s.ramUsagePct >= 85 && parseRawExtras(s.rawPayloadJson).swapPct >= 35),
    )) {
      out.push({
        category: 'RAM_LEAK',
        severity: 'CRITICAL',
        component: 'RAM',
        title: 'Kritik Bellek Doygunluğu',
        description: `RAM kullanımı %${ram} (Swap %${swapPct}). Bellek yetersizliği nedeniyle sistem yanıt süresi bozulabilir.`,
        confidence: 0.92,
        metrics: { ramUsagePct: ram, swapPct, ramSlopePerMin: ramSlope },
      });
    } else if (stableWorkload && ram >= 72) {
      const growth = sustainedProcessMemoryGrowth(window);
      if (!growth) return;
      out.push({
        category: 'RAM_LEAK',
        severity: 'WARNING',
        component: 'RAM',
        title: 'Erken Uyarı: Süreç Belleğinde Kalıcı Artış',
        description: `${growth.processName} belleği ve toplam RAM kullanımı beş dakikalık gözlemde artış gösterdi. RAM %${ram}. Sürecin bellek davranışı incelenmeli.`,
        confidence: 0.83,
        metrics: { ramUsagePct: ram, swapPct, ramSlopePerMin: ramSlope, ...growth },
      });
    }
  }

  private checkDiskDegradation(
    snapshot: TelemetrySnapshot,
    window: TelemetrySnapshot[],
    readIops: number,
    writeIops: number,
    out: CandidateAlert[],
  ): void {
    const totalMbS = round2(snapshot.diskReadMbS + snapshot.diskWriteMbS);
    const totalIops = round2(readIops + writeIops);
    const maxCap = snapshot.diskMaxUsagePct;

    const recent = window.slice(-CONFIRMATION_SAMPLES);
    const sustainedIo = recent.length === CONFIRMATION_SAMPLES && recent.every((s) => {
      const extras = parseRawExtras(s.rawPayloadJson);
      return s.diskReadMbS + s.diskWriteMbS >= 250 || extras.readIops + extras.writeIops >= 10_000;
    });
    if (maxCap >= 95) {
      out.push({
        category: 'DISK_IO_DEGRADATION',
        severity: 'CRITICAL',
        component: 'DISK',
        title: 'Kritik Disk Kapasite Riski',
        description: `Disk doluluğu %${maxCap}, toplam aktarım ${totalMbS} MB/s (${totalIops} IOPS).`,
        confidence: 0.9,
        metrics: { diskMaxUsagePct: maxCap, totalMbS, totalIops },
      });
    } else if (maxCap >= 90 || sustainedIo) {
      out.push({
        category: 'DISK_IO_DEGRADATION',
        severity: maxCap >= 90 ? 'WARNING' : 'INFO',
        component: 'DISK',
        title: maxCap >= 90 ? 'Yüksek Disk Doluluğu' : 'Sürekli Yüksek Disk G/Ç Yükü',
        description: `Disk doluluğu %${maxCap}, aktarım hızı ${totalMbS} MB/s (${totalIops} IOPS).`,
        confidence: 0.8,
        metrics: { diskMaxUsagePct: maxCap, totalMbS, totalIops },
      });
    }
  }

  private async checkWheaErrors(
    snapshot: TelemetrySnapshot,
    dto: CreateTelemetryDto | undefined,
    out: CandidateAlert[],
  ): Promise<void> {
    const hwErrors = dto?.hardware_errors || [];
    if (!hwErrors.length) return;

    const nowMs = Date.now();
    const recentErrors = await findHardwareEventsInWindow(this.errorRepo, snapshot.host, nowMs - 60_000, nowMs + 5_001);
    const hasFatal = hwErrors.some(
      (e) => e.event_type === 'Error' || e.event_id === 18 || e.event_id === 41,
    );

    const severity: AnomalySeverity =
      hasFatal || recentErrors.length >= 3 ? 'CRITICAL' : 'WARNING';

    out.push({
      category: 'WHEA_HARDWARE_ERROR',
      severity,
      component: 'SYSTEM',
      title:
        severity === 'CRITICAL'
          ? 'Kritik Donanım Hata Kaydı (WHEA / Kernel-Power)'
          : 'Erken Uyarı: Düzeltilmiş Donanım Hatası (WHEA)',
      description: `İşletim sistemi olay günlüğünde ${
        hwErrors.length
      } yeni donanım olayı tespit edildi (EventID: ${
        hwErrors.map((e) => e.event_id).join(', ') || 'log'
      }).`,
      confidence: severity === 'CRITICAL' ? 0.98 : 0.9,
      metrics: {
        newEvents: hwErrors.length,
        eventIds: hwErrors.map((e) => e.event_id),
        recentStoredCount: recentErrors.length,
      },
    });
  }

  private checkMultivariateZScore(
    snapshot: TelemetrySnapshot,
    window: TelemetrySnapshot[],
    out: CandidateAlert[],
  ): void {
    const recent = window.slice(-CONFIRMATION_SAMPLES);
    if (!recent.every((s) => sameWorkload(s, snapshot))) return;
    const baseline = window.slice(0, -CONFIRMATION_SAMPLES).filter((s) => sameWorkload(s, snapshot));
    if (baseline.length < 8) return;

    const metrics: Array<[string, (s: TelemetrySnapshot) => number | null, number]> = [
      ['cpuUsagePct', (s) => s.cpuUsagePct, 3],
      ['ramUsagePct', (s) => s.ramUsagePct, 1],
      ['diskTotalMbS', (s) => s.diskReadMbS + s.diskWriteMbS, 10],
    ];

    const zScores: Record<string, number> = {};
    let eligibleMetrics = 0;
    for (const [name, value, floor] of metrics) {
      const hist = baseline.map(value).filter((v): v is number => v !== null);
      const candidates = recent.map(value).filter((v): v is number => v !== null);
      if (hist.length < 8 || candidates.length !== CONFIRMATION_SAMPLES) continue;
      eligibleMetrics++;
      const { mean, std } = meanStd(hist);
      const zValues = candidates.map((v) => (v - mean) / Math.max(std, floor));
      if (zValues.every((z) => z >= 2.5)) zScores[name] = round2(Math.min(...zValues));
    }

    const zVals = Object.values(zScores);
    if (zVals.length === 0) return;
    const rmsZ = round2(
      Math.sqrt(zVals.reduce((sum, z) => sum + z * z, 0) / eligibleMetrics),
    );
    const maxAbsZ = round2(Math.max(...zVals.map((z) => Math.abs(z))));
    if (rmsZ >= 2.5 || maxAbsZ >= 3.2) {
      out.push({
        category: 'MULTIVARIATE_ZSCORE',
        severity: 'INFO',
        component: 'SYSTEM',
        title: 'Kaynak Kullanımı Artışı',
        description: `Telemetri, benzer yükteki ölçümlere göre art arda ${CONFIRMATION_SAMPLES} örnekte saptı (RMS Z=${rmsZ}, Max |Z|=${maxAbsZ}).`,
        confidence: 0.78,
        metrics: { rmsZ, maxAbsZ, zScores },
      });
    }
  }

  async getAlerts(options: {
    host?: string;
    severity?: string;
    unacknowledgedOnly?: boolean;
    warningsOnly?: boolean;
    sinceMs?: number;
    limit?: number;
  }) {
    const where: Record<string, unknown> = {};
    if (options.host) where.host = options.host;
    if (options.severity) where.severity = options.severity.toUpperCase();
    if (options.warningsOnly) {
      if (!options.severity) where.severity = Not('INFO');
      where.category = Not('TEST_NOTIFICATION');
    }
    if (options.unacknowledgedOnly) where.acknowledged = 0;
    if (options.sinceMs !== undefined) where.detectedAtMs = MoreThanOrEqual(options.sinceMs);

    const rows = await this.alertRepo.find({
      where,
      order: { detectedAtMs: 'DESC', id: 'DESC' },
      take: options.limit ?? 50,
    });

    return rows.map((row) => this.formatAlert(row));
  }

  async getAlertGroups(host: string) {
    const cutoffMs = Date.now() - 15 * 60_000;
    const base = { host, severity: Not<AnomalySeverity>('INFO') };
    const order = { detectedAtMs: 'DESC', id: 'DESC' } as const;
    const [active, history] = await Promise.all([
      this.alertRepo.find({
        where: { ...base, acknowledged: 0, detectedAtMs: MoreThanOrEqual(cutoffMs) },
        order, take: 50,
      }),
      this.alertRepo.find({
        where: [{ ...base, detectedAtMs: LessThan(cutoffMs) }, { ...base, acknowledged: Not(0) }],
        order, take: 20,
      }),
    ]);
    return { active: active.map((row) => this.formatAlert(row)),
      history: history.map((row) => this.formatAlert(row)) };
  }

  async createTestNotification(host: string) {
    const now = Date.now();
    const alert = await this.alertRepo.save(this.alertRepo.create({
      host, detectedAtMs: now, detectedAtIso: new Date(now).toISOString(),
      category: 'TEST_NOTIFICATION', severity: 'WARNING', component: 'SYSTEM',
      title: 'Test bildirimi',
      description: 'Donanım İzleyici bildirim denemesi.',
      confidence: 0, metricsJson: '{}', acknowledged: 0,
    }));
    return this.formatAlert(alert);
  }

  private formatAlert(row: AnomalyAlert) {
    return {
      ...row,
      detectedAtMs: Number(row.detectedAtMs),
      metrics: row.metricsJson ? JSON.parse(row.metricsJson) : {},
    };
  }

  async acknowledgeAlert(id: number) {
    const alert = await this.alertRepo.findOne({ where: { id } });
    if (!alert) {
      throw new NotFoundException(`Alert #${id} not found`);
    }
    alert.acknowledged = 1;
    const saved = await this.alertRepo.save(alert);
    return {
      ...saved,
      detectedAtMs: Number(saved.detectedAtMs),
      metrics: saved.metricsJson ? JSON.parse(saved.metricsJson) : {},
    };
  }
}
