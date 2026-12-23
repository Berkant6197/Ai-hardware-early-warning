// Microsoft bug check references, kept separate from community observations.
export const stopReferences = [
  { code: '0x00000124', title: 'WHEA_UNCORRECTABLE_ERROR', plainExplanation: 'Windows düzeltilemeyen bir donanım hatası kaydetmiş. WHEA kaydındaki bileşen ve hata türünü incele.',
    url: 'https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/bug-check-0x124---whea-uncorrectable-error' },
  { code: '0x00000116', title: 'VIDEO_TDR_FAILURE', plainExplanation: 'Windows görüntü sürücüsünü sıfırlayıp görüntüyü geri getirememiş. Son sürücü değişikliği ve GPU ölçümlerini kontrol et.',
    url: 'https://learn.microsoft.com/windows-hardware/drivers/debugger/bug-check-0x116---video-tdr-failure' },
  { code: '0x00000133', title: 'DPC_WATCHDOG_VIOLATION', plainExplanation: 'Bir çekirdek görevi çok uzun sürmüş. Aygıt ve sürücü kayıtlarını dökümle birlikte incele.',
    url: 'https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/bug-check-0x133-dpc-watchdog-violation' },
  { code: '0x0000009F', title: 'DRIVER_POWER_STATE_FAILURE', plainExplanation: 'Bir sürücü güç durumu geçişini tamamlayamamış. Uyku ve uyanma zamanlarıyla karşılaştır.',
    url: 'https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/bug-check-0x9f--driver-power-state-failure' },
  { code: '0x0000001A', title: 'MEMORY_MANAGEMENT', plainExplanation: 'Bellek yönetimi kritik bir hata bildirmiş. Tek başına fiziksel RAM arızası göstermez.',
    url: 'https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/bug-check-0x1a--memory-management' },
  { code: '0x0000007A', title: 'KERNEL_DATA_INPAGE_ERROR', plainExplanation: 'Windows gerekli çekirdek verisini depolamadan belleğe okuyamamış. Disk olaylarını ve yedeklerini kontrol et.',
    url: 'https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/bug-check-0x7a--kernel-data-inpage-error' },
  { code: '0x00000050', title: 'PAGE_FAULT_IN_NONPAGED_AREA', plainExplanation: 'Sistem geçersiz bir bellek adresine erişmiş. Hata veren modülü ve bellek testi sonucunu incele.',
    url: 'https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/bug-check-0x50--page-fault-in-nonpaged-area' },
  { code: '0x000000EF', title: 'CRITICAL_PROCESS_DIED', plainExplanation: 'Windows için kritik bir işlem sonlanmış. Öncesindeki sistem ve depolama olaylarını incele.',
    url: 'https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/bug-check-0xef--critical-process-died' },
  { code: '0x0000003B', title: 'SYSTEM_SERVICE_EXCEPTION', plainExplanation: 'Bir sistem hizmeti çalışırken beklenmeyen hata oluşmuş. Dökümdeki istisna kodunu kontrol et.',
    url: 'https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/bug-check-0x3b--system-service-exception' },
  { code: '0x0000000A', title: 'IRQL_NOT_LESS_OR_EQUAL', plainExplanation: 'Çekirdek düzeyinde uygun olmayan bellek erişimi olmuş. Sürücü ve hata adresi ayrıntıları gerekir.',
    url: 'https://learn.microsoft.com/windows-hardware/drivers/debugger/bug-check-0xa--irql-not-less-or-equal' },
  { code: '0x00000101', title: 'CLOCK_WATCHDOG_TIMEOUT', plainExplanation: 'İşlemcinin bir bölümünden zamanında yanıt alınamadı. Tek başına parça arızası göstermez.',
    url: 'https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/bug-check-0x101---clock-watchdog-timeout' },
  { code: '0x000000D1', title: 'DRIVER_IRQL_NOT_LESS_OR_EQUAL', plainExplanation: 'Bir sürücü geçersiz bellek erişimi yapmış. Hangi sürücü olduğunu belirlemek için döküm gerekir.',
    url: 'https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/bug-check-0xd1--driver-irql-not-less-or-equal' },
  { code: '0x00020001', title: 'HYPERVISOR_ERROR', plainExplanation: 'Sanallaştırma katmanında kritik bir hata oluşmuş. Tek başına arızalı bir parça göstermez.',
    url: 'https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/bug-check-0x20001--hypervisor-error' },
].map(r => ({ ...r, id: 'MS-' + r.code }));

export function lookupStop(input: string) {
  const value = input.toUpperCase().replace(/[ -]/g, '_');
  const hex = input.match(/\b0x([a-f0-9]{1,8})\b/i)?.[1];
  return stopReferences.find(r => hex ? r.code === '0x' + hex.toUpperCase().padStart(8, '0') :
    new RegExp('(?:^|[^A-Z0-9])' + r.title + '(?![A-Z0-9])').test(value));
}
