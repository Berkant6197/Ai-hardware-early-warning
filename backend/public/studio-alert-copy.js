const measures = {
  cpuUsagePct: ['İşlemci kullanımı', ' %'],
  ramUsagePct: ['Bellek (RAM) kullanımı', ' %'],
  diskTotalMbS: ['Disk aktarım hızı', ' MB/sn'],
  gpuTempC: ['Ekran kartı sıcaklığı', ' °C'],
};
const number = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 2 });
const join = new Intl.ListFormat('tr-TR');
const measured = (prefix, value, unit) => Number.isFinite(value)
  ? prefix + number.format(value) + unit + '. ' : '';

export function explainAlert(alert) {
  const metrics = alert.metrics ?? {};
  const info = 'Bu gözlem bilgi amaçlıdır. Tek başına bir arıza teşhisi koymaya yetmez.';
  switch (alert.category) {
    case 'CPU_SATURATION':
      return { title: alert.title, summary: alert.description, meaning: info, keys: ['cpuUsagePct'] };
    case 'MULTIVARIATE_ZSCORE': {
      const keys = Object.keys(measures).filter(key => Number.isFinite(metrics.zScores?.[key]));
      const labels = keys.map(key => measures[key][0]);
      const names = join.format(labels);
      return {
        title: labels.length === 1 ? names + ' arttı' : 'Bazı ölçümler yükseldi',
        summary: labels.length
          ? names + ', benzer yükteki önceki ölçümlere göre birkaç ölçüm boyunca daha yüksek çıktı.'
          : 'Bazı ölçümler benzer yükteki önceki kayıtlardan farklı çıktı. Bu kayıtta hangi ölçümün değiştiği belirtilmemiş.',
        meaning: alert.severity === 'INFO' ? info :
          'Bu kayıt önceki ölçümlere göre bir değişim gösteriyor. Arıza değerlendirmesi için olay anındaki değerlere ve diğer kayıtlara bakılır.',
        keys,
      };
    }
    case 'THERMAL_THROTTLING': {
      const clockDropped = Number.isFinite(metrics.clockDropPct) && metrics.clockDropPct >= 15 &&
        /saat hızı düşüşü/i.test(alert.title || '');
      return { title: clockDropped ? 'Ekran kartı ısındı ve yavaşladı' : 'Ekran kartı sıcaklığı yükseldi',
        summary: measured('Ölçülen sıcaklık ', metrics.gpuTempC, ' °C') +
          (clockDropped ? 'Yük altında ekran kartının çalışma hızı da düştü.' : 'Sıcaklık takibi bu olayı yüksek sıcaklık veya devam eden artış nedeniyle kaydetti.'),
        keys: ['gpuTempC'] };
    }
    case 'GPU_FAN_FAILURE':
      return { title: 'Isınan ekran kartında fan hızı sıfır okundu',
        summary: measured('Ölçülen sıcaklık ', metrics.gpuTempC, ' °C') +
          'Sıcaklık yükselirken fan hızı sıfır ölçüldü. Bu ölçüm soğutmanın kontrol edilmesi gerektiğini gösterir.',
        keys: ['gpuTempC'] };
    case 'VRAM_BOTTLENECK':
      return { title: 'Ekran kartının belleği doluyor',
        summary: measured('Ekran kartı belleği kullanımı %', metrics.vramPct ?? metrics.gpuVramPct, '') +
          'Ekran kartına ait bellekte boş alan azaldığında oyun veya görüntü işleme performansı düşebilir.',
        keys: ['gpuVramPct'] };
    case 'RAM_LEAK':
      return { title: metrics.processName ? metrics.processName + ' daha fazla bellek kullanmaya başladı' : 'Bilgisayar belleği büyük ölçüde doldu',
        summary: measured('Bellek kullanımı %', metrics.ramUsagePct, '') + (metrics.processName
          ? 'Uygulamanın ve bilgisayarın toplam bellek kullanımı gözlem boyunca arttı.'
          : 'Kullanılabilir bellek azaldığında bilgisayar daha yavaş tepki verebilir.'),
        keys: ['ramUsagePct'] };
    case 'DISK_IO_DEGRADATION':
      return alert.severity === 'INFO'
        ? { title: 'Diskte okuma veya yazma trafiği yükseldi',
            summary: measured('Toplam aktarım hızı ', metrics.totalMbS, ' MB/sn') +
              'Disk bir süre yoğun okuma veya yazma yaptı.', meaning: info, keys: ['diskTotalMbS'] }
        : { title: 'Diskte boş alan azaldı',
            summary: measured('En dolu disk bölümünün doluluğu %', metrics.diskMaxUsagePct, '') +
              'Boş alan azaldığında dosya kaydetme ve güncelleme işlemleri zorlaşabilir.', keys: ['diskMaxUsagePct'] };
    case 'WHEA_HARDWARE_ERROR':
      return { title: alert.title || 'Windows bir sistem olayı kaydetti',
        summary: alert.description || 'Kaydın kaynağını ve içeriğini aşağıdaki Windows kayıtlarında inceleyebilirsin.', keys: [] };
    case 'TEST_NOTIFICATION':
      return { title: 'Deneme bildirimi', summary: 'Bildirimlerin görünüp görünmediğini kontrol etmek için oluşturuldu.', keys: [] };
    default:
      return { title: alert.title || 'Donanım kaydı', summary: 'İzleyici bu olayı kaydetti. Mevcut ölçümleri ve teknik ayrıntıları aşağıda inceleyebilirsin.', keys: [] };
  }
}

export function incidentReading(sample, key) {
  if (key === 'diskTotalMbS') {
    return Number.isFinite(sample.diskReadMbS) && Number.isFinite(sample.diskWriteMbS)
      ? sample.diskReadMbS + sample.diskWriteMbS : null;
  }
  return sample[key];
}

export function incidentMetricLabel(key) {
  return measures[key] ?? ({
    gpuVramPct: ['Ekran kartı belleği kullanımı', ' %'],
    diskMaxUsagePct: ['Disk doluluğu', ' %'],
  })[key];
}
