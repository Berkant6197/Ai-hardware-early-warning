import { HardwareErrorEvent } from '../telemetry/entities/hardware-error-event.entity';
import { TelemetrySummary } from '../telemetry/entities/telemetry-summary.entity';
import { stopReferences } from './stop-codes';

type Event = Pick<HardwareErrorEvent, 'source' | 'eventId' | 'occurredAtIso' | 'message'>;
const stopCodes = Object.fromEntries(stopReferences.map(r => [r.code, r.title + '. ' + r.plainExplanation]));

export function crashRecords(events: Event[]) {
  return events.filter(e => e.eventId === 1001 &&
    /^(bugcheck|(?:microsoft-windows-)?wer-systemerrorreporting)$/i.test(e.source));
}

export function stopCode(event?: Event) {
  const hex = event?.message.match(/\b0x([0-9a-f]{1,8})\b/i)?.[1];
  return hex ? '0x' + hex.toUpperCase().padStart(8, '0') : undefined;
}

export function describeCrashes(events: Event[], days: number) {
  const crashes = crashRecords(events);
  const resets = events.filter(e => e.eventId === 41 && /^(microsoft-windows-)?kernel-power$/i.test(e.source));
  const abrupt = events.filter(e => e.eventId === 6008 && /^eventlog$/i.test(e.source));
  const lines = [`Son ${days} günde bu cihaz için uygulamada ${crashes.length} mavi ekran kaydı buldum.`];
  if (resets.length || abrupt.length) {
    lines.push(`Beklenmedik kapanma kayıtları: Kernel-Power 41 (${resets.length}), EventLog 6008 (${abrupt.length}). Aynı kapanma iki kayıt oluşturabilir. Bunlar tek başına mavi ekranı veya güç kaynağı arızasını kanıtlamaz.`);
  }
  if (!crashes.length) {
    lines.push('Eksik kayıt olabilir. Windows’ta Güvenilirlik geçmişini görüntüle seçeneğini ara ve olay günündeki kırmızı çarpıya tıkla.');
    return lines.join('\n');
  }
  const last = crashes[0];
  const time = Date.parse(last.occurredAtIso);
  const code = stopCode(last);
  lines.push(`Son rapor ${new Date(time).toLocaleString('tr-TR')} tarihinde yazılmış. ${code ? 'Hata kodu ' + code + '. ' + (stopCodes[code] ?? '') : 'Durma kodu okunamadı.'}`);
  // Windows writes 1001 on reboot. Earlier records can also belong to the next boot.
  const nearby = events.filter(e => {
    const age = time - Date.parse(e.occurredAtIso);
    return age > 0 && age <= 3600000 && (
      (/^(microsoft-windows-)?whea-logger$/i.test(e.source) && [17, 18, 19, 47].includes(e.eventId)) ||
      (/^(disk|storahci|stornvme|iastor\w*)$/i.test(e.source) && [7, 11, 51, 129, 153].includes(e.eventId)) ||
      (/^display$/i.test(e.source) && e.eventId === 4101) ||
      (/^nvlddmkm$/i.test(e.source) && [13, 14, 153].includes(e.eventId)));
  });
  lines.push(nearby.length
    ? 'Raporun yazılmasından önceki saatte incelenebilecek kayıtlar: ' + nearby.slice(0, 5).map(e => e.source + ' ' + e.eventId).join(', ') + '.'
    : 'Rapordan önceki bir saatte kayıtlı belirgin işlemci, disk veya ekran kartı hata işareti bulamadım.');
  lines.push('Rapor yeniden başlatmada yazılabilir. Bu nedenle hangi belirtilerin çökmeden önce oluştuğunu ve olayın önlenebilir olup olmadığını bu kayıtlardan kesinleştiremiyorum. Hata dökümü varsa WinDbg ile incelemek sonraki adımdır.');
  return lines.join('\n');
}

// Screening thresholds for repeated heat, not manufacturer limits or lifetime estimates.
export const heatThresholds = { CPU: 90, GPU: 82 };
export function heatPatterns(minutes: TelemetrySummary[], end: number) {
  const day = 86400000;
  const rows = minutes.filter(m => {
    const start = Date.parse(m.windowStartIso);
    return start >= end - 7 * day && start % 60000 === 0 && Date.parse(m.windowEndIso) <= end;
  });
  return (['CPU', 'GPU'] as const).map(key => {
    const name = key === 'CPU' ? 'İşlemci' : 'Ekran kartı';
    const threshold = heatThresholds[key];
    const observed = new Set<number>();
    const hot = new Map<number, number>();
    let peak = -Infinity;
    for (const m of rows) {
      const avg = key === 'CPU' ? m.cpuTempAvg : m.gpuTempAvg;
      if (avg == null) continue;
      const index = Math.floor((end - Date.parse(m.windowEndIso)) / day);
      observed.add(index);
      peak = Math.max(peak, (key === 'CPU' ? m.cpuTempMax : m.gpuTempMax) ?? avg);
      if (avg >= threshold) hot.set(index, (hot.get(index) ?? 0) + 1);
    }
    const repeated = [...hot.values()].filter(count => count >= 10).length;
    const detail = repeated
      ? `${repeated} günde en az 10 ayrı dakikanın ortalaması ${threshold}°C veya üzerindeydi.`
      : `Hiçbir günde ${threshold}°C ve üzeri ortalama görülen 10 ayrı dakika yok.`;
    return { key, name, threshold, repeated, latestHot: hot.has(0),
      text: observed.size ? `${name}: ${observed.size} günde ölçüm var. En yüksek değer ${peak}°C. ${detail}`
        : `${name} sıcaklığı için dakika kaydı yok.` };
  });
}

export const heatAdvice = 'Isınma birden fazla gün tekrarlamış. Ağır uygulamalar kapalıyken de sürüyorsa hava çıkışlarının açık olduğunu kontrol et ve cihazın modeline ait sıcaklık sınırlarını incele.';

export function describeHeat(minutes: TelemetrySummary[], end: number, component?: 'CPU' | 'GPU') {
  const lines = ['Son 7 günün tamamlanmış dakika özetlerini inceledim.'];
  const patterns = heatPatterns(minutes, end).filter(p => !component || component === p.key);
  lines.push(...patterns.map(p => p.text));
  if (patterns.some(p => p.repeated >= 3)) lines.push(heatAdvice);
  lines.push('Ölçüm olmayan zamanlar bilinmiyor. Bu tarama eşikleri parçanın kalan ömrünü veya arızayı göstermez.');
  return lines.join('\n');
}
