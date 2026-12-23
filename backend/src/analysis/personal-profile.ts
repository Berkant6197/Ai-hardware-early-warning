import { TelemetrySummary } from '../telemetry/entities/telemetry-summary.entity';
import { round2 } from './math.util';

function median(xs: number[]) {
  const s = [...xs].sort((a,b) => a-b);
  return (s[Math.floor(s.length/2)] + s[Math.floor((s.length-1)/2)]) / 2;
}

// Fit one robust reference per host and workload regime using only prior days.
export function personalProfile(history: TelemetrySummary[], end = Date.now()) {
  const day = 86400000;
  const hours = history.filter(h => h.windowType === '1h' && h.deviceWindowKey &&
    Date.parse(h.windowStartIso) % 3600000 === 0 && Date.parse(h.windowEndIso) <= end &&
    Date.parse(h.windowStartIso) >= end - 31*day && h.underLoadSampleCount !== null &&
    h.sampleCount > 0 && (h.observedMinutes ?? 0) >= 20)
    .sort((a,b) => b.windowStartIso.localeCompare(a.windowStartIso));
  const latest = hours[0];
  if (!latest || end - Date.parse(latest.windowEndIso) > day)
    return { status: 'learning', metrics: [], text: 'Son 24 saatte en az 20 dakikası ölçülmüş bir saat yok.' };
  const cutoff = Date.parse(latest.windowStartIso) - day;
  const ratio = (h: TelemetrySummary) => h.underLoadSampleCount! / h.sampleCount;
  const similar = (h: TelemetrySummary) => h.host === latest.host && Math.abs(ratio(h)-ratio(latest)) <= 0.15;
  const training = hours.filter(h => similar(h) && Date.parse(h.windowEndIso) <= cutoff && !h.criticalCount);
  const fields = [
    ['İşlemci', '%', 10, (h: TelemetrySummary) => h.cpuAvg],
    ['RAM', '%', 8, (h: TelemetrySummary) => h.ramAvg],
    ['GPU', '%', 12, (h: TelemetrySummary) => h.gpuLoadAvg],
    ['VRAM', '%', 10, (h: TelemetrySummary) => h.gpuVramAvg],
    ['Disk aktarımı', ' MB/sn', 15, (h: TelemetrySummary) => h.diskReadAvg + h.diskWriteAvg],
  ] as const;
  const metrics = fields.flatMap(([name, unit, floor, read]) => {
    const current = read(latest);
    if (current == null) return [];
    const days = new Map<string, number[]>();
    for (const row of training) {
      const value = read(row);
      if (value == null) continue;
      const date = row.windowStartIso.slice(0,10);
      days.set(date, [...(days.get(date) ?? []), value]);
    }
    if (days.size < 5) return [];
    const values = [...days.values()].map(median);
    const reference = median(values);
    const threshold = reference + Math.max(floor, 4.45 * median(values.map(v => Math.abs(v-reference))));
    const high = current > threshold;
    return [{ name, days: days.size, reference: round2(reference), current: round2(current), high,
      text: name + ' (' + unit.trim() + '): ' + round2(reference) + ' → ' + round2(current) + (high ? ' (alışılmışın üzerinde)' : '') }];
  });
  if (!metrics.length) return { status: 'learning', metrics, text: 'Öğrenme sürüyor. En az beş ayrı günde benzer yükte ölçüm gerekiyor.' };
  const text = ['Benzer yükte önceki günlerin ortancası → son uygun saatin ortalaması (' +
    new Date(latest.windowEndIso).toLocaleString('tr-TR') + ' bitişi)', ...metrics.map(m => m.text),
    'Kullanım artışı tek başına arıza göstermez.'].join('\n');
  return { status: metrics.some(m => m.high) ? 'changed' : 'stable', metrics, text };
}
