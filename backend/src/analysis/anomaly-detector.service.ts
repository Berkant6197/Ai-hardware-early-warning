import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import { CreateTelemetryDto } from '../telemetry/dto/create-telemetry.dto';
import { HardwareErrorEvent } from '../telemetry/entities/hardware-error-event.entity';
import { TelemetrySnapshot } from '../telemetry/entities/telemetry-snapshot.entity';
import {
  AnomalyAlert,
  AnomalyCategory,
  AnomalySeverity,
  HardwareComponent,
} from './entities/anomaly-alert.entity';
import { linearSlopePerMin, meanStd, parseRawExtras, round2 } from './math.util';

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

  async evaluateSnapshot(
    snapshot: TelemetrySnapshot,
    dto?: CreateTelemetryDto,
  ): Promise<AnomalyAlert[]> {
    const recentDesc = await this.snapshotRepo.find({
      where: { host: snapshot.host },
      order: { timestampMs: 'DESC', id: 'DESC' },
      take: 20,
    });

    const window = [...recentDesc].reverse();
    if (!window.some((s) => s.id === snapshot.id)) {
      window.push(snapshot);
    }

    const extras = parseRawExtras(snapshot.rawPayloadJson);
    const candidates: CandidateAlert[] = [];

    this.checkThermalThrottling(snapshot, window, extras.gpuClockMhz, candidates);
    this.checkVramBottleneck(snapshot, window, candidates);
    this.checkRamLeak(snapshot, window, extras.swapPct, candidates);
    this.checkDiskDegradation(snapshot, extras.readIops, extras.writeIops, candidates);
    await this.checkWheaErrors(snapshot, dto, candidates);
    this.checkMultivariateZScore(snapshot, window, candidates);

    const nowMs = Number(snapshot.timestampMs) || Date.now();
    const persisted: AnomalyAlert[] = [];

    for (const candidate of candidates) {
      const duplicate = await this.alertRepo.findOne({
        where: {
          host: snapshot.host,
          category: candidate.category,
          severity: candidate.severity,
          detectedAtMs: MoreThanOrEqual(nowMs - ALERT_COOLDOWN_MS),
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

    return persisted;
  }

  private checkThermalThrottling(
    snapshot: TelemetrySnapshot,
    window: TelemetrySnapshot[],
    currentClockMhz: number | null,
    out: CandidateAlert[],
  ): void {
    const gpuTemp = snapshot.gpuTempC;
    if (gpuTemp === null) return;

    const tempPoints = window
      .filter((s): s is TelemetrySnapshot & { gpuTempC: number } => s.gpuTempC !== null)
      .map((s) => ({ tMs: Number(s.timestampMs), val: s.gpuTempC }));
    const tempSlope = linearSlopePerMin(tempPoints);

    const clocks = window
      .map((s) => parseRawExtras(s.rawPayloadJson).gpuClockMhz)
      .filter((c): c is number => c !== null && c > 0);
    const peakClock = clocks.length ? Math.max(...clocks) : null;
    const clockDropPct =
      peakClock && currentClockMhz
        ? round2(((peakClock - currentClockMhz) / peakClock) * 100)
        : 0;

    const gpuLoad = snapshot.gpuLoadPct ?? 0;

    if (gpuTemp >= 75 && snapshot.gpuFanPct !== null && snapshot.gpuFanPct === 0) {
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

    if (
      gpuTemp >= 86 ||
      (gpuTemp >= 80 && gpuLoad >= 85 && clockDropPct >= 15)
    ) {
      out.push({
        category: 'THERMAL_THROTTLING',
        severity: 'CRITICAL',
        component: 'GPU',
        title: 'Aktif GPU Termal Darboğazı (Thermal Throttling)',
        description: `GPU sıcaklığı ${gpuTemp}°C seviyesine ulaştı${
          clockDropPct >= 15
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
    } else if (gpuTemp >= 72 && tempSlope !== null && tempSlope >= 2.5) {
      out.push({
        category: 'THERMAL_THROTTLING',
        severity: 'WARNING',
        component: 'GPU',
        title: 'Erken Uyarı: Hızlı GPU Sıcaklık Artış Trendi',
        description: `GPU sıcaklığı ${gpuTemp}°C iken dakikada +${tempSlope}°C hızla yükseliyor; termal sınıra yaklaşılıyor.`,
        confidence: 0.84,
        metrics: {
          gpuTempC: gpuTemp,
          gpuLoadPct: gpuLoad,
          tempSlopePerMin: tempSlope,
        },
      });
    }
  }

  private checkVramBottleneck(
    snapshot: TelemetrySnapshot,
    window: TelemetrySnapshot[],
    out: CandidateAlert[],
  ): void {
    const vram = snapshot.gpuVramPct;
    if (vram === null) return;

    const vramPoints = window
      .filter((s): s is TelemetrySnapshot & { gpuVramPct: number } => s.gpuVramPct !== null)
      .map((s) => ({ tMs: Number(s.timestampMs), val: s.gpuVramPct }));
    const vramSlope = linearSlopePerMin(vramPoints);

    if (vram >= 95) {
      out.push({
        category: 'VRAM_BOTTLENECK',
        severity: 'CRITICAL',
        component: 'GPU',
        title: 'Kritik GPU VRAM Darboğazı',
        description: `GPU bellek (VRAM) doluluğu %${vram} seviyesinde; sistem belleğine taşma ve kare hızı düşüşü beklenir.`,
        confidence: 0.92,
        metrics: { gpuVramPct: vram, vramSlopePerMin: vramSlope },
      });
    } else if (vram >= 85 || (vram >= 75 && vramSlope !== null && vramSlope >= 3.0)) {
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
    out: CandidateAlert[],
  ): void {
    const ram = snapshot.ramUsagePct;
    const ramPoints = window.map((s) => ({
      tMs: Number(s.timestampMs),
      val: s.ramUsagePct,
    }));
    const ramSlope = linearSlopePerMin(ramPoints);

    if (ram >= 92 || (ram >= 85 && swapPct >= 35)) {
      out.push({
        category: 'RAM_LEAK',
        severity: 'CRITICAL',
        component: 'RAM',
        title: 'Kritik Bellek Doygunluğu / Olası Bellek Sızıntısı',
        description: `RAM kullanımı %${ram} (Swap %${swapPct}). Bellek yetersizliği nedeniyle sistem yanıt süresi bozulabilir.`,
        confidence: 0.92,
        metrics: { ramUsagePct: ram, swapPct, ramSlopePerMin: ramSlope },
      });
    } else if (
      window.length >= 4 &&
      ram >= 72 &&
      ramSlope !== null &&
      ramSlope >= 1.5
    ) {
      out.push({
        category: 'RAM_LEAK',
        severity: 'WARNING',
        component: 'RAM',
        title: 'Erken Uyarı: Sürekli Artan RAM Kullanım Trendi',
        description: `RAM kullanımı %${ram} seviyesinde ve dakikada +${ramSlope}% oranında düzenli artıyor (olası bellek sızıntısı).`,
        confidence: 0.83,
        metrics: { ramUsagePct: ram, swapPct, ramSlopePerMin: ramSlope },
      });
    }
  }

  private checkDiskDegradation(
    snapshot: TelemetrySnapshot,
    readIops: number,
    writeIops: number,
    out: CandidateAlert[],
  ): void {
    const totalMbS = round2(snapshot.diskReadMbS + snapshot.diskWriteMbS);
    const totalIops = round2(readIops + writeIops);
    const maxCap = snapshot.diskMaxUsagePct;

    if (maxCap >= 95 || totalMbS >= 500 || totalIops >= 20_000) {
      out.push({
        category: 'DISK_IO_DEGRADATION',
        severity: 'CRITICAL',
        component: 'DISK',
        title: 'Kritik Disk I/O Doygunluğu veya Kapasite Riski',
        description: `Disk doluluğu %${maxCap}, toplam aktarım ${totalMbS} MB/s (${totalIops} IOPS).`,
        confidence: 0.9,
        metrics: { diskMaxUsagePct: maxCap, totalMbS, totalIops },
      });
    } else if (maxCap >= 90 || totalMbS >= 250 || totalIops >= 10_000) {
      out.push({
        category: 'DISK_IO_DEGRADATION',
        severity: 'WARNING',
        component: 'DISK',
        title: 'Yüksek Disk G/Ç Yükü veya Kapasite Uyarısı',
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
    if (hwErrors.length === 0 && snapshot.hardwareErrorCount === 0) {
      return;
    }

    const recentErrors = await this.errorRepo.find({
      where: { host: snapshot.host },
      order: { id: 'DESC' },
      take: 10,
    });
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
        hwErrors.length || snapshot.hardwareErrorCount
      } yeni donanım olayı tespit edildi (EventID: ${
        hwErrors.map((e) => e.event_id).join(', ') || 'log'
      }).`,
      confidence: severity === 'CRITICAL' ? 0.98 : 0.9,
      metrics: {
        newEvents: hwErrors.length || snapshot.hardwareErrorCount,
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
    const baseline = window.filter((s) => s.id !== snapshot.id);
    if (baseline.length < 8) return;

    const pairs: Array<[string, number, number[]]> = [
      ['cpuUsagePct', snapshot.cpuUsagePct, baseline.map((s) => s.cpuUsagePct)],
      ['ramUsagePct', snapshot.ramUsagePct, baseline.map((s) => s.ramUsagePct)],
      [
        'diskTotalMbS',
        snapshot.diskReadMbS + snapshot.diskWriteMbS,
        baseline.map((s) => s.diskReadMbS + s.diskWriteMbS),
      ],
    ];

    if (snapshot.gpuTempC !== null) {
      const gpuTemps = baseline
        .map((s) => s.gpuTempC)
        .filter((v): v is number => v !== null);
      if (gpuTemps.length >= 6) {
        pairs.push(['gpuTempC', snapshot.gpuTempC, gpuTemps]);
      }
    }

    const zScores: Record<string, number> = {};
    const zVals: number[] = [];
    for (const [name, current, hist] of pairs) {
      const { mean, std } = meanStd(hist);
      if (std < 0.25) continue;
      const z = round2((current - mean) / std);
      zScores[name] = z;
      zVals.push(z);
    }

    if (zVals.length === 0) return;
    const rmsZ = round2(
      Math.sqrt(zVals.reduce((sum, z) => sum + z * z, 0) / zVals.length),
    );
    const maxAbsZ = round2(Math.max(...zVals.map((z) => Math.abs(z))));

    if (rmsZ >= 3.5) {
      out.push({
        category: 'MULTIVARIATE_ZSCORE',
        severity: 'CRITICAL',
        component: 'SYSTEM',
        title: 'Çok Değişkenli İstatistiksel Anomali Sıçraması',
        description: `Birden fazla donanım metriği normal taban dağılımından keskin biçimde saptı (RMS Z=${rmsZ}, Max |Z|=${maxAbsZ}).`,
        confidence: 0.88,
        metrics: { rmsZ, maxAbsZ, zScores },
      });
    } else if (rmsZ >= 2.5 || maxAbsZ >= 3.2) {
      out.push({
        category: 'MULTIVARIATE_ZSCORE',
        severity: 'WARNING',
        component: 'SYSTEM',
        title: 'Çok Değişkenli Sapma Uyarısı',
        description: `Telemetri profilinde normal pencereye göre istatistiksel sapma gözlendi (RMS Z=${rmsZ}, Max |Z|=${maxAbsZ}).`,
        confidence: 0.78,
        metrics: { rmsZ, maxAbsZ, zScores },
      });
    }
  }

  async getAlerts(options: {
    host?: string;
    severity?: string;
    unacknowledgedOnly?: boolean;
    limit?: number;
  }) {
    const where: Record<string, unknown> = {};
    if (options.host) where.host = options.host;
    if (options.severity) where.severity = options.severity.toUpperCase();
    if (options.unacknowledgedOnly) where.acknowledged = 0;

    const rows = await this.alertRepo.find({
      where,
      order: { id: 'DESC' },
      take: options.limit ?? 50,
    });

    return rows.map((row) => ({
      ...row,
      detectedAtMs: Number(row.detectedAtMs),
      metrics: row.metricsJson ? JSON.parse(row.metricsJson) : {},
    }));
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
