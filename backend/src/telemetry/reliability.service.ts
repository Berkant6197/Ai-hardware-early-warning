import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, LessThan, LessThanOrEqual, MoreThan, Repository } from 'typeorm';
import { AnomalyAlert } from '../analysis/entities/anomaly-alert.entity';
import { Diagnostic, Diagnostics, Drive, Outcome } from './entities/diagnostic.entity';
import { TelemetrySnapshot } from './entities/telemetry-snapshot.entity';
import { MAX_SAMPLE_GAP_MS } from '../analysis/workload';

const DAY = 86400000;
const numeric = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const labels = { ramUsagePct: 'RAM %92', gpuTempC: 'GPU 86°C', gpuVramPct: 'VRAM %95',
  diskHealth: 'Windows disk durumu Unhealthy' };

export function diskSummary(d: Drive, rows: Diagnostic[]) {
  const reasons: string[] = [];
  const counts = d.kind === 'HDD' && [d.smart197, d.smart198].some(v => numeric(v) && v > 0);
  if (counts) reasons.push('Bekleyen veya düzeltilemeyen sektör kaydı var.');
  if (d.health === 'Unhealthy' || d.health === 'Warning') reasons.push('Windows disk sağlığı uyarısı var.');
  if (d.critical) reasons.push('NVMe kritik uyarı bayrağı etkin.');
  if ([d.mediaErrors, d.reads, d.writes].some(v => numeric(v) && v > 0)) reasons.push('Kalıcı veri veya aktarım hatası kaydı var.');
  const history = rows.flatMap(row => {
    const drive = row.data.disks.find(v => d.key && v.key === d.key && v.model === d.model && v.source === d.source);
    return drive ? [{ time: Number(row.time), drive }] : [];
  });
  if (numeric(d.smart5) && d.smart5 > 0) {
    const past = history.find(h => numeric(h.drive.smart5) && h.drive.smart5! < d.smart5!);
    if (past) reasons.push('Yeniden atanan sektör sayısı arttı.');
  }
  const wear = d.kind === 'SSD' && numeric(d.wear) && d.wear <= 255 ? d.wear : null;
  const health = { Healthy: 'Sağlıklı', Warning: 'Uyarı', Unhealthy: 'Sorun bildirildi' }[d.health] ?? 'Bilinmiyor';
  const lines = [d.model + ' (' + d.source + ') — Windows: ' + health + '.'];
  if (numeric(d.hours)) lines.push(d.hours + ' saat çalışma.');
  if (numeric(d.mediaErrors)) lines.push('Depolama ortamı hatası: ' + d.mediaErrors + '.');
  if (numeric(d.smart5)) lines.push('Yeniden atanan sektör: ' + d.smart5 + '.');
  if (numeric(d.smart197)) lines.push('Bekleyen sektör: ' + d.smart197 + '.');
  if (numeric(d.smart198)) lines.push('Düzeltilemeyen sektör: ' + d.smart198 + '.');
  let estimatedDays: number | null = null;
  if (wear !== null) {
    lines.push('Bildirilen aşınma %' + wear + '. Bu oran arıza olasılığı değildir.');
    if (wear >= 90) reasons.push('Tahmini yazma dayanımı sınırına yaklaşıldı veya sınır aşıldı.');
    const series = history.filter(h => numeric(h.drive.wear));
    if (series.length && wear < 100) {
      const first = series[0];
      const days = (series[series.length - 1].time - first.time) / DAY;
      const rise = wear - first.drive.wear!;
      if (days >= 30 && rise >= 2 && new Set(series.map(p => Math.floor(p.time / DAY))).size >= 7 &&
          series.every((p, i) => !i || p.drive.wear! >= series[i-1].drive.wear!)) {
        estimatedDays = Math.ceil((100 - wear) * days / rise);
        lines.push('Bu kullanım hızı sürerse %100 aşınma göstergesine yaklaşık ' + estimatedDays +
          ' gün kalır. Bu hesap diskin bozulacağı tarihi vermez.');
      } else lines.push('Süre tahmini için en az 30 günlük geçmiş, 7 ölçüm günü ve 2 puanlık tutarlı artış gerekiyor.');
    }
  } else lines.push('Aşınma yüzdesi okunamadığı için kalan süre hesaplanamıyor.');
  if (reasons.length) lines.push(...reasons, 'Önemli dosyalarını yedekle ve üreticinin disk tanılamasını kontrol et.');
  return { text: lines.join(' '), wear, estimatedDays, warning: !!reasons.length, sectorRisk: counts };
}

export function batterySummary(b: Diagnostics['batteries'][number]) {
  if (!numeric(b.design) || !numeric(b.full) || !b.design || !b.full || Math.max(b.design,b.full) >= 0xffffffff) {
    return { text: 'Batarya kapasitesi okunamadı.', wear: null, warning: false };
  }
  const wear = Math.max(0, Math.round(1000 * (1 - b.full / b.design)) / 10);
  return { wear, warning: wear >= 20, text: 'Bataryanın tam dolum kapasitesi ' + b.full +
    ', tasarım kapasitesi ' + b.design + '. Tahmini kapasite kaybı %' + wear +
    '. Bu, anlık şarj oranı değildir.' };
}

@Injectable()
export class ReliabilityService {
  constructor(
    @InjectRepository(Diagnostic) private readonly reports: Repository<Diagnostic>,
    @InjectRepository(Outcome) private readonly outcomes: Repository<Outcome>,
    @InjectRepository(AnomalyAlert) private readonly alerts: Repository<AnomalyAlert>,
    @InjectRepository(TelemetrySnapshot) private readonly samples: Repository<TelemetrySnapshot>,
  ) {}

  private history(host: string, time: number) {
    return this.reports.find({ where: { host, time: Between(time - 180 * DAY, time) }, order: { time: 'ASC' } });
  }

  recentReports(host: string, end: number) {
    return this.reports.find({ where: { host, time: Between(end - 9*DAY,end) }, order: { time: 'ASC' } });
  }

  validate(time: number, data: Diagnostics) {
    const stamp = Date.parse(data.measuredAt);
    if (!Number.isFinite(stamp) || stamp > time + 5000 ||
        [data.disks, data.batteries, data.dumps].some(a => !Array.isArray(a) || a.length > 64 ||
          a.some(v => !v || typeof v !== 'object' || Array.isArray(v))) ||
        data.dumps.some(d => !numeric(d.writtenMs) || (d.code != null &&
          (typeof d.code !== 'string' || !/^0x[0-9a-f]{8}$/i.test(d.code)))) ||
        data.disks.some(d => typeof d.model !== 'string' || typeof d.health !== 'string' ||
          (d.key != null && typeof d.key !== 'string'))) throw new BadRequestException('Invalid diagnostic report');
  }

  async record(host: string, time: number, data: Diagnostics, live: boolean) {
    const stamp = Date.parse(data.measuredAt);
    await this.reports.upsert({ host, time: stamp, data }, ['host', 'time']);
    const saved: AnomalyAlert[] = [];
    if (!live || time - stamp > 300000) return saved;
    const history = await this.history(host, stamp);
    const items = [
      ...data.disks.map(d => ({ key: d.key, category: 'SMART_HEALTH' as const, summary: diskSummary(d, history) })),
      ...data.batteries.map(b => ({ key: b.key, category: 'BATTERY_WEAR' as const, summary: batterySummary(b) })),
    ];
    for (const { key, category, summary } of items) {
      if (!summary.warning) continue;
      const disk = category === 'SMART_HEALTH';
      const recent = await this.alerts.findBy({ host, category, detectedAtMs: MoreThan(time - DAY) });
      if (recent.some(a => JSON.parse(a.metricsJson).device === key)) continue;
      saved.push(await this.alerts.save(this.alerts.create({
        host, category, component: disk ? 'DISK' : 'SYSTEM', severity: 'WARNING',
        title: disk ? 'Disk sağlık göstergelerini kontrol et' : 'Batarya kapasitesi azaldı',
        detectedAtMs: time, detectedAtIso: new Date(time).toISOString(), description: summary.text,
        confidence: 1, metricsJson: JSON.stringify({ ...summary, device: key, observationOnly: true }),
      })));
    }
    return saved;
  }

  async get(host: string) {
    const rows = await this.history(host, Date.now() + 5000);
    const data = rows.at(-1)?.data;
    if (!data) return null;
    return { ...data, disks: data.disks.map(d => ({ ...d, ...diskSummary(d, rows) })),
      batteries: data.batteries.map(b => ({ ...b, ...batterySummary(b) })) };
  }

  async track(sample: TelemetrySnapshot, alerts: AnomalyAlert[]) {
    const startMs = Number(sample.timestampMs);
    const host = sample.host;
    for (const a of alerts) {
      if (a.severity !== 'WARNING') continue;
      let metric: Outcome['metric'];
      let threshold: number;
      let device = '';
      if (a.category === 'THERMAL_THROTTLING') { metric = 'gpuTempC'; threshold = 86; }
      else if (a.category === 'VRAM_BOTTLENECK') { metric = 'gpuVramPct'; threshold = 95; }
      else if (a.category === 'RAM_LEAK') { metric = 'ramUsagePct'; threshold = 92; }
      else if (a.category === 'SMART_HEALTH') {
        const m = JSON.parse(a.metricsJson);
        if (!m.sectorRisk || !m.device) continue;
        device = m.device;
        metric = 'diskHealth'; threshold = 1;
        const d = (await this.get(host))?.disks.find(x => x.key === device);
        if (d?.health !== 'Healthy') continue;
      } else continue;
      if (metric !== 'diskHealth') {
        if (sample[metric] === null || sample[metric]! >= threshold) continue;
        if (metric !== 'ramUsagePct') device = sample.gpuName ?? '';
      }
      if (await this.outcomes.existsBy({ host, metric, device, endMs: MoreThan(startMs) })) continue;
      const endMs = startMs + (metric === 'diskHealth' ? 7 * DAY : 600000);
      await this.outcomes.save({ host, alertId: a.id, startMs, endMs, metric, device, threshold });
    }
  }

  async settle(now: number) {
    const pending = await this.outcomes.findBy({ status: 'pending', endMs: LessThanOrEqual(now) });
    for (const row of pending) {
      const start = Number(row.startMs), end = Number(row.endMs);
      const host = row.host, metric = row.metric;
      const readings: Array<[number, number]> = [];
      if (metric === 'diskHealth') {
        const data = await this.reports.findBy({ host, time: Between(start + 1, end) });
        for (const r of data) {
          const d = r.data.disks.find(v => v.key === row.device);
          if (d && ['Healthy', 'Warning', 'Unhealthy'].includes(d.health)) readings.push([Number(r.time), Number(d.health === 'Unhealthy')]);
        }
      } else {
        const samples = await this.samples.find({ where: { host, timestampMs: Between(start + 1, end) },
          select: { timestampMs: true, gpuName: true, ramUsagePct: true, gpuTempC: true, gpuVramPct: true } });
        for (const s of samples) {
          const v = s[metric];
          if (numeric(v) && (metric === 'ramUsagePct' || (s.gpuName ?? '') === row.device)) readings.push([Number(s.timestampMs), v]);
        }
      }
      readings.sort((a,b) => a[0] - b[0]);
      const hit = readings.find(([, value]) => value >= row.threshold);
      const maxGap = metric === 'diskHealth' ? 1800000 : MAX_SAMPLE_GAP_MS;
      const times = [start, ...readings.map(([t]) => t), end];
      const gap = times.some((t, i) => i > 0 && t - times[i-1] > maxGap);
      row.status = hit ? 'hit' : gap ? 'unknown' : 'miss';
      row.leadSeconds = hit ? Math.round((hit[0] - start) / 1000) : null;
      await this.outcomes.save(row);
    }
    if (now % 3600000 === 0) await this.reports.delete({ time: LessThan(now - 180 * DAY) });
  }

  async results(host: string) {
    const rows = await this.outcomes.find({ where: { host }, order: { startMs: 'DESC' }, take: 100 });
    const counts = { pending: 0, hit: 0, miss: 0, unknown: 0 };
    for (const r of rows) counts[r.status]++;
    return { counts, entries: rows.map(r => ({ ...r, target: labels[r.metric] })) };
  }
}
