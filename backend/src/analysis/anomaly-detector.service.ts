import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, LessThan, MoreThan, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { CreateTelemetryDto } from '../telemetry/dto/create-telemetry.dto';
import { HardwareErrorEvent } from '../telemetry/entities/hardware-error-event.entity';
import { findHardwareEventsInWindow } from '../telemetry/hardware-events';
import { TelemetrySnapshot } from '../telemetry/entities/telemetry-snapshot.entity';
import { findLatestSnapshot, isLiveTelemetry } from '../telemetry/current-telemetry';
import {
  AnomalyAlert,
  AnomalyCategory,
  AnomalySeverity,
  HardwareComponent,
} from './entities/anomaly-alert.entity';
import { linearSlopePerMin, meanStd, parseRawExtras, round2 } from './math.util';
import { CONFIRMATION_SAMPLES, describeWorkload, MAX_SAMPLE_GAP_MS, sameWorkload } from './workload';
import { MEMORY_OBSERVATION_MS, MEMORY_WARNING_PCT, sustainedProcessMemoryGrowth } from './memory-trend';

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
const DISK_CAPACITY_COOLDOWN_MS = 24 * 60 * 60_000;
const DISK_CAPACITY_WARNING_PCT = 90;
const LEGACY_PROCESS_COOLDOWN_MS = 30 * 60_000;
const RECENT_SAMPLE_LIMIT = 20;
const CPU_HIGH_PCT = 80;
const CPU_CONFIRMATION_MS = 30_000;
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
  private readonly diskCapacityWrites = new Map<string, Promise<AnomalyAlert | null>>();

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
    if (snapshot.cpuUsagePct >= CPU_HIGH_PCT) await this.checkCpuLoad(snapshot, candidates);
    const memoryWindow = snapshot.ramUsagePct >= MEMORY_WARNING_PCT
      ? await this.getRecentWindow(snapshot, MEMORY_OBSERVATION_MS, 3001) : window;
    this.checkRamLeak(snapshot, memoryWindow, extras.swapPct, stableWorkload, candidates);
    this.checkDiskDegradation(snapshot, window, extras.readIops, extras.writeIops, candidates);
    await this.checkWheaErrors(snapshot, dto, candidates);
    if (stableWorkload) this.checkMultivariateZScore(snapshot, window, candidates);

    const nowMs = Number(snapshot.timestampMs) || Date.now();
    const persisted: AnomalyAlert[] = [];

    for (const candidate of candidates) {
      const persist = async () => {
        if (await this.hasDuplicateAlert(snapshot.host, nowMs, candidate)) return null;
        return this.alertRepo.save(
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
      };
      if (candidate.category === 'DISK_IO_DEGRADATION' && candidate.severity !== 'INFO') {
        const pending = this.diskCapacityWrites.get(snapshot.host);
        const write = pending ? pending.catch(() => null).then(persist) : persist();
        this.diskCapacityWrites.set(snapshot.host, write);
        try {
          const saved = await write;
          if (saved) persisted.push(saved);
        } finally {
          if (this.diskCapacityWrites.get(snapshot.host) === write) this.diskCapacityWrites.delete(snapshot.host);
        }
      } else {
        const saved = await persist();
        if (saved) persisted.push(saved);
      }
    }

    return { alerts: persisted, workloadState };
  }

  private async hasDuplicateAlert(host: string, nowMs: number, candidate: CandidateAlert) {
    const { category, severity, metrics } = candidate;
    const where = { host, category, severity };
    if (category === 'DISK_IO_DEGRADATION' && severity !== 'INFO') {
      return this.alertRepo.existsBy({
        host, category, severity: Not('INFO'),
        detectedAtMs: MoreThan(nowMs - DISK_CAPACITY_COOLDOWN_MS),
      });
    }
    if (category !== 'RAM_LEAK' || severity !== 'WARNING') {
      return this.alertRepo.existsBy({ ...where, detectedAtMs: Between(nowMs - ALERT_COOLDOWN_MS, nowMs) });
    }

    const start = metrics.processStartedAtMs;
    const since = typeof start === 'number' ? start : nowMs - LEGACY_PROCESS_COOLDOWN_MS;
    const previous = await this.alertRepo.find({
      select: { metricsJson: true },
      where: { ...where, detectedAtMs: Between(since, nowMs) },
    });
    return previous.some((alert) => {
      try {
        const old = JSON.parse(alert.metricsJson);
        return old?.processId === metrics.processId && old.processName === metrics.processName &&
          (start == null || old.processStartedAtMs == null || old.processStartedAtMs === start);
      } catch {
        return false;
      }
    });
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
      (s) => (s.gpuTempC ?? 0) >= 75 && (s.gpuLoadPct ?? 0) >= 50 &&
        (parseRawExtras(s.rawPayloadJson).gpuFanRpm ?? s.gpuFanPct) === 0,
    );
    const { gpuFanRpm } = parseRawExtras(snapshot.rawPayloadJson);
    if ((gpuFanRpm ?? snapshot.gpuFanPct) === 0 && (gpuTemp >= 86 || fanStoppedUnderLoad)) {
      out.push({
        category: 'GPU_FAN_FAILURE',
        severity: 'CRITICAL',
        component: 'GPU',
        title: 'Kritik GPU Fan Durması / Soğutma Arızası Riski',
        description: `GPU sıcaklığı ${gpuTemp}°C seviyesindeyken fan hızı ${gpuFanRpm === 0 ? '0 RPM' : '%0'} görünüyor. Soğutma fanı sıkışmış, kablosu çıkmış veya fan kontrolcüsü arızalı olabilir.`,
        confidence: 0.95,
        metrics: {
          gpuTempC: gpuTemp,
          gpuFanPct: snapshot.gpuFanPct,
          gpuFanRpm,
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

  private async checkCpuLoad(snapshot: TelemetrySnapshot, out: CandidateAlert[]) {
    // Include the sample before the time boundary even with irregular polling.
    const window = await this.getRecentWindow(snapshot, CPU_CONFIRMATION_MS + MAX_SAMPLE_GAP_MS, 301);
    let first = window.length - 1;
    while (first > 0 && window[first - 1].cpuUsagePct >= CPU_HIGH_PCT) first--;
    const duration = Number(snapshot.timestampMs) - Number(window[first].timestampMs);
    if (duration < CPU_CONFIRMATION_MS) return;
    const previous = window[window.length - 2];
    if (Number(previous.timestampMs) - Number(window[first].timestampMs) >= CPU_CONFIRMATION_MS) return;
    out.push({
      category: 'CPU_SATURATION',
      component: 'CPU',
      severity: 'INFO',
      title: 'İşlemci kullanımı yüksek seyrediyor',
      description: `İşlemci kullanımı en az 30 saniye boyunca %80 veya üzerinde kaldı. Son ölçüm %${snapshot.cpuUsagePct}.`,
      confidence: 1,
      metrics: { cpuUsagePct: snapshot.cpuUsagePct, durationMs: duration },
    });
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
    } else if (stableWorkload && ram >= MEMORY_WARNING_PCT) {
      const growth = sustainedProcessMemoryGrowth(window);
      if (!growth) return;
      out.push({
        category: 'RAM_LEAK',
        severity: 'WARNING',
        component: 'RAM',
        title: 'Erken Uyarı: Süreç Belleğinde Kalıcı Artış',
        description: `${growth.processName} belleği ve toplam RAM kullanımı ${growth.observationMinutes} dakika boyunca arttı. RAM %${ram}. Sürecin bellek davranışı incelenmeli.`,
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
    } else if (maxCap >= DISK_CAPACITY_WARNING_PCT || sustainedIo) {
      out.push({
        category: 'DISK_IO_DEGRADATION',
        severity: maxCap >= DISK_CAPACITY_WARNING_PCT ? 'WARNING' : 'INFO',
        component: 'DISK',
        title: maxCap >= DISK_CAPACITY_WARNING_PCT ? 'Yüksek Disk Doluluğu' : 'Sürekli Yüksek Disk G/Ç Yükü',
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
    const hasFatal = hwErrors.some((e) => e.event_type === 'Error');
    const crash = hwErrors.some(e => e.event_id === 1001 && /^(bugcheck|(?:microsoft-windows-)?wer-systemerrorreporting)$/i.test(e.source));
    const reset = hwErrors.some(e => (e.event_id === 41 && /^(microsoft-windows-)?kernel-power$/i.test(e.source)) ||
      (e.event_id === 6008 && /^eventlog$/i.test(e.source)));
    const storage = hwErrors.some(e => [129, 153].includes(e.event_id) && /^(disk|storahci|stornvme|iastor\w*)$/i.test(e.source));

    const severity: AnomalySeverity =
      hasFatal || recentErrors.length >= 3 ? 'CRITICAL' : 'WARNING';

    out.push({
      category: 'WHEA_HARDWARE_ERROR',
      severity,
      component: 'SYSTEM',
      title: crash ? 'Windows mavi ekran raporu kaydetti' : reset ? 'Beklenmedik kapanma kaydı'
        : storage ? 'Depolama işlemi gecikti' : 'Windows sistem olay kaydı',
      description: (crash ? 'Hata kodu ve olası belirtiler için asistana “Neden mavi ekran aldım?” diye sor. '
        : reset ? 'Bu kayıt tek başına güç kaynağı arızası veya mavi ekran kanıtı değildir. '
        : storage ? 'Disk işlemi gecikmiş veya yeniden denenmiş olabilir. Tekrarlanırsa dosyalarını yedekle ve disk sağlığını kontrol et. ' : '') +
        `İşletim sistemi olay günlüğünde ${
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
    id?: number;
    component?: string;
    host?: string;
    severity?: string;
    unacknowledgedOnly?: boolean;
    warningsOnly?: boolean;
    sinceMs?: number;
    limit?: number;
  }) {
    const where: Record<string, unknown> = {};
    if (options.id !== undefined) where.id = options.id;
    if (options.component) where.component = options.component;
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
    const [active, history, diskCapacity, latest] = await Promise.all([
      this.alertRepo.find({
        where: { ...base, category: Not('DISK_IO_DEGRADATION'), acknowledged: 0, detectedAtMs: MoreThanOrEqual(cutoffMs) },
        order, take: 50,
      }),
      this.alertRepo.find({
        where: [{ ...base, detectedAtMs: LessThan(cutoffMs) }, { ...base, acknowledged: Not(0) }],
        order, take: 20,
      }),
      this.alertRepo.findOne({
        where: { ...base, category: 'DISK_IO_DEGRADATION',
          detectedAtMs: MoreThan(Date.now() - DISK_CAPACITY_COOLDOWN_MS) },
        order,
      }),
      findLatestSnapshot(this.snapshotRepo, host),
    ]);
    if (diskCapacity?.acknowledged === 0 && latest && isLiveTelemetry(latest.timestampMs) &&
        latest.diskMaxUsagePct >= DISK_CAPACITY_WARNING_PCT) {
      active.push(diskCapacity);
      active.sort((a, b) => Number(b.detectedAtMs) - Number(a.detectedAtMs) || b.id - a.id);
      const historyIndex = history.findIndex((row) => row.id === diskCapacity.id);
      if (historyIndex >= 0) history.splice(historyIndex, 1);
    }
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
