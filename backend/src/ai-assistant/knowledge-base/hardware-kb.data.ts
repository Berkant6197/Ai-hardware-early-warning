export interface KnowledgeEntry {
  id: string;
  title: string;
  component: 'CPU' | 'GPU' | 'RAM' | 'DISK' | 'PSU' | 'SYSTEM';
  categories: string[];
  eventIds: number[];
  keywords: string[];
  severity: 'WARNING' | 'CRITICAL';
  plainExplanation: string;
  technicalRootCause: string;
  recommendedActions: string[];
}

export const HARDWARE_KNOWLEDGE_BASE: KnowledgeEntry[] = [
  {
    id: 'KB-COOLING-DRIFT',
    title: 'Benzer güç ve yükte soğutma davranışının değişmesi',
    component: 'SYSTEM',
    categories: ['COOLING_DRIFT'],
    eventIds: [],
    keywords: ['fan', 'devir', 'aynı güç', 'sıcaklık', 'soğutma', 'watt'],
    severity: 'WARNING',
    plainExplanation: 'Cihazın önceki ölçümlerine göre sıcaklık yükselmiş veya benzer fan ayarında devir düşmüş. Uyarıdaki değerler hangi değişimin görüldüğünü gösterir.',
    technicalRootCause: 'Ortam sıcaklığı, toz, hava akışı, fan profili veya sensör değişikliği olasıdır. Tek başına bu eğilim parça arızası veya kalan ömür göstermez.',
    recommendedActions: ['Oda sıcaklığını, hava girişlerini ve son fan ayarı değişikliklerini kontrol et. Benzer bir uygulamada tekrar ölç.'],
  },
  {
    id: 'KB-WHEA-19',
    title: 'WHEA-Logger Event ID 19 — Düzeltilmiş Donanım Hatası (Erken Uyarı)',
    component: 'CPU',
    categories: ['WHEA_HARDWARE_ERROR'],
    eventIds: [19],
    keywords: ['whea', '19', 'corrected', 'düzeltilmiş', 'cache', 'voltaj', 'overclock', 'mavi ekran'],
    severity: 'WARNING',
    plainExplanation:
      'Windows düzeltilmiş bir donanım hatası kaydetti. Tekrarlanıyorsa olayın ayrıntılarını incelemek gerekir. Tek kayıt gelecekte mavi ekran yaşanacağını göstermez.',
    technicalRootCause:
      'CPU L1/L2/L3 önbellek ECC düzeltmesi, yetersiz Vcore/SoC voltajı, agresif XMP/EXPO bellek profili veya anakart VRM ısınması nedeniyle düzeltilmiş Machine Check Exception (MCE).',
    recommendedActions: [
      'Son dönemde yapılan hız aşırtma (overclock) veya undervolt ayarlarını varsayılana döndürün.',
      'BIOS ve anakart yonga seti (chipset) sürücülerini güncelleyin.',
      'Bu uyarının haftalık tekrar sıklığını izleyin; artıyorsa RAM testi (MemTest86) yapın.',
    ],
  },
  {
    id: 'KB-WHEA-18',
    title: 'WHEA-Logger Event ID 18 — Kritik İşlemci / Veri Yolu Hatası',
    component: 'CPU',
    categories: ['WHEA_HARDWARE_ERROR'],
    eventIds: [18],
    keywords: ['whea', '18', 'fatal', 'kritik', 'processor', 'core', 'bus', 'reset', 'donma'],
    severity: 'CRITICAL',
    plainExplanation:
      'İşlemci çekirdeği veya veri yolunda sistemin düzeltemediği kritik bir donanım hatası meydana geldi. Ani kilitlenme veya yeniden başlama riski yüksektir.',
    technicalRootCause:
      'Fatal Machine Check Exception (APIC ID çekirdek hatası, Cache Hierarchy Error veya PCIe kök veri yolu arızası); fiziksel silikon kararsızlığı veya güç dağıtımı yetersizliği.',
    recommendedActions: [
      'Önemli verilerinizi vakit kaybetmeden yedekleyin.',
      'Güç kaynağından (PSU) gelen 8-pin CPU kablosunun tam oturduğundan emin olun.',
      'İşlemci sıcaklıklarını kontrol edin; stok ayarlarda da sürüyorsa yetkili servis incelemesi gerekir.',
    ],
  },
  {
    id: 'KB-WHEA-47',
    title: 'WHEA-Logger Event ID 47 — Bellek (RAM) Modülü Hatası',
    component: 'RAM',
    categories: ['WHEA_HARDWARE_ERROR', 'RAM_LEAK'],
    eventIds: [47],
    keywords: ['whea', '47', 'memory', 'ram', 'bellek', 'dimm', 'ecc'],
    severity: 'CRITICAL',
    plainExplanation:
      'Bilgisayarın RAM modüllerinde okuma/yazma sırasında donanımsal bellek hatası tespit edildi.',
    technicalRootCause:
      'Fiziksel RAM hücresi arızası, anakart DIMM yuvası temas sorunu veya kararsız XMP/DOCP bellek zamanlamaları.',
    recommendedActions: [
      'Windows Bellek Tanılama veya MemTest86 ile RAM modüllerini tek tek test edin.',
      'RAM çubuklarını söküp altın pinleri temizleyerek farklı yuvalarda deneyin.',
      'XMP/EXPO hız profilini kapatıp standart JEDEC frekansında kararlılığı doğrulayın.',
    ],
  },
  {
    id: 'KB-NVLDDMKM-14',
    title: 'nvlddmkm (13/14/153) & Display (4101) — Ekran Kartı Sürücü / TDR Sıfırlanması',
    component: 'GPU',
    categories: ['WHEA_HARDWARE_ERROR'],
    eventIds: [13, 14, 153, 4101],
    keywords: ['nvlddmkm', 'display', '4101', '14', '13', '153', 'tdr', 'ekran kartı', 'sürücü', 'siyah ekran'],
    severity: 'CRITICAL',
    plainExplanation:
      'Ekran kartı sürücüsü anlık olarak yanıt vermeyi durdurdu ve Windows ekranı kurtarmak için kartı sıfırladı. Oyunlarda siyah ekran veya donma olarak hissedilir.',
    technicalRootCause:
      'GPU Timeout Detection and Recovery (TDR): aşırı GPU overclock, VRAM/lehim yorulması, PCIe güç kablosu gevşekliği veya bozuk ekran kartı sürücüsü.',
    recommendedActions: [
      'DDU (Display Driver Uninstaller) ile mevcut GPU sürücüsünü temiz kaldırıp WHQL sürümü kurun.',
      'Ekran kartına giden 8-pin/12VHPWR güç kablolarının ayrık ve tam takılı olduğunu kontrol edin.',
      'Sık tekrar ediyorsa GPU çekirdek/VRAM frekanslarını veya güç limitini geçici olarak biraz düşürüp test edin.',
    ],
  },
  {
    id: 'KB-GPU-THERMAL',
    title: 'GPU Termal Darboğazı (Thermal Throttling)',
    component: 'GPU',
    categories: ['THERMAL_THROTTLING'],
    eventIds: [],
    keywords: ['sıcaklık', 'ısınma', 'thermal', 'throttling', 'gpu', 'ekran kartı', 'fps düşüşü', 'kasma'],
    severity: 'CRITICAL',
    plainExplanation:
      'Ekran kartınız kritik sıcaklık sınırına yaklaştı veya ulaştı; kendini yanmaktan korumak için çalışma hızını (frekansını) otomatik düşürüyor. Bu da performans kaybına yol açar.',
    technicalRootCause:
      'Yüksek GPU yükü altında yetersiz ısı transferi (kurumuş termal macun, tozlanmış soğutucu blok veya yetersiz kasa egzoz hava akışı) nedeniyle TjMax koruma eşiğinin tetiklenmesi.',
    recommendedActions: [
      'Kasa içi toz birikimini temizleyin ve GPU fanlarının serbestçe döndüğünü doğrulayın.',
      'Kasanın ön hava giriş ve arka/üst egzoz fan dengesini iyileştirin.',
      'Kart 2 yaşından büyükse ve yüksek sıcaklık devam ediyorsa GPU termal macun/ped bakımını planlayın.',
    ],
  },
  {
    id: 'KB-GPU-FAN-ZERO',
    title: 'Yüksek GPU Sıcaklığında Sıfır Fan Hızı (Fan Arızası Şüphesi)',
    component: 'GPU',
    categories: ['GPU_FAN_FAILURE', 'THERMAL_THROTTLING'],
    eventIds: [],
    keywords: ['fan', '0%', 'dönmüyor', 'soğutma', 'gpu', 'ekran kartı', 'ısınma'],
    severity: 'CRITICAL',
    plainExplanation:
      'Ekran kartı sıcaklığı 75°C üzerine çıkmasına rağmen fan hızı %0 görünüyor. Normalde kartların sıfır-RPM modu 55–60°C civarında kapanır; fanlar dönmüyorsa kart hızla aşırı ısınabilir.',
    technicalRootCause:
      'GPU fan motoru sıkışması, kablo temassızlığı, 3. parti fan kontrol yazılımı çakışması veya VBIOS fan eğrisi bozulması.',
    recommendedActions: [
      'Hemen kasa yan kapağından ekran kartı fanlarının fiziksel olarak dönüp dönmediğini gözlemleyin.',
      'Fanı engelleyen bir kablo veya toz yumağı varsa bilgisayarı kapatıp temizleyin.',
      'MSI Afterburner vb. yazılımlarda özel fan profili varsa varsayılana sıfırlayın.',
    ],
  },
  {
    id: 'KB-GPU-VRAM',
    title: 'GPU VRAM (Video Belleği) Darboğazı',
    component: 'GPU',
    categories: ['VRAM_BOTTLENECK'],
    eventIds: [],
    keywords: ['vram', 'video belleği', 'ekran kartı belleği', 'doku', 'stutter', 'takılma'],
    severity: 'WARNING',
    plainExplanation:
      'Ekran kartının kendi hızlı belleği (VRAM) dolma sınırına ulaştı. Kart, ihtiyaç duyduğu verileri daha yavaş olan sistem RAM’ine taşırdığı için ani takılmalar (stutter) yaşanabilir.',
    technicalRootCause:
      'Yüksek çözünürlük/doku paketi veya aynı anda çalışan GPU uygulamalarının (oyun + yapay zeka modeli + tarayıcı donanım hızlandırma) fiziksel VRAM kapasitesini aşması.',
    recommendedActions: [
      'Oyunlarda "Texture Quality" (Doku Kalitesi) veya Ray Tracing ayarını bir kademe düşürün.',
      'Arka planda VRAM tüketen tarayıcı sekmelerini, Wallpaper Engine veya yerel AI araçlarını kapatın.',
    ],
  },
  {
    id: 'KB-GPU-THERMAL-AGING',
    title: 'Uzun Vadeli Termal Eskime / Termal Macun Kuruması Trendi',
    component: 'GPU',
    categories: ['THERMAL_THROTTLING'],
    eventIds: [],
    keywords: ['eğim', 'trend', 'eskime', 'termal macun', 'toz', 'bakım', 'erken uyarı'],
    severity: 'WARNING',
    plainExplanation:
      'Ekran kartının aynı yük altında ısınma hızı (dakikadaki °C artış eğimi) normalden yüksek seyrediyor. Bu durum genellikle soğutucu bloğun tozlanması veya termal macunun kurumaya başlamasının erken işaretidir.',
    technicalRootCause:
      'Termal arayüz malzemesinin (TIM) pompa-dışı (pump-out) etkisiyle iletkenliğini kaybetmesi veya kanatçık direncinin artması.',
    recommendedActions: [
      'Basınçlı hava ile soğutucu kanatçıklarını ve kasa toz filtrelerini temizleyin.',
      'Zaman serisi özetlerinde yük altındaki ortalama sıcaklığın önümüzdeki günlerde artıp artmadığını takip edin.',
    ],
  },
  {
    id: 'KB-RAM-LEAK',
    title: 'Sürekli Artan Bellek Kullanımı / Olası Bellek Sızıntısı (RAM Leak)',
    component: 'RAM',
    categories: ['RAM_LEAK'],
    eventIds: [],
    keywords: ['ram', 'bellek', 'sızıntı', 'leak', 'swap', 'disk belleği', 'yavaşlama', 'donma'],
    severity: 'WARNING',
    plainExplanation:
      'Sistem belleği (RAM) düzenli bir artış eğimiyle doluyor. Bir uygulama kullandığı belleği serbest bırakmıyor olabilir; RAM dolup diske (Swap) taştıkça bilgisayar belirgin biçimde yavaşlar.',
    technicalRootCause:
      'Uygulama veya sürücü düzeyinde memory leak (serbest bırakılmayan heap tahsisleri) nedeniyle çalışma kümesinin monoton büyümesi ve sayfa dosyası (pagefile) baskısının artması.',
    recommendedActions: [
      'En çok bellek tüketen ilk 5 işlem listesini kontrol edip bellek kullanımı sürekli büyüyen uygulamayı yeniden başlatın.',
      'Tarayıcıda uzun süredir açık kalan ağır sekmeleri kapatın veya sekme uyutma özelliğini etkinleştirin.',
    ],
  },
  {
    id: 'KB-DISK-7-52',
    title: 'Disk Event ID 7 & 52 — Bad Block ve S.M.A.R.T. Arıza Öngörüsü',
    component: 'DISK',
    categories: ['DISK_IO_DEGRADATION', 'WHEA_HARDWARE_ERROR'],
    eventIds: [7, 52],
    keywords: ['disk', 'ssd', 'hdd', 'smart', 'bad block', '7', '52', 'veri kaybı', 'bozulma'],
    severity: 'CRITICAL',
    plainExplanation:
      'Depolama diskinizde bozuk veri bloğu (Bad Block) veya S.M.A.R.T. erken arıza uyarısı tespit edildi. Bu, diskin fiziksel ömrünün sonuna yaklaştığının en güçlü işaretidir.',
    technicalRootCause:
      'NAND flash aşınması (yedek blokların tükenmesi) veya HDD plaka/okuma kafası hasarı nedeniyle S.M.A.R.T. eşik ihlali.',
    recommendedActions: [
      'DERHAL önemli dosyalarınızı harici bir diske veya buluta yedekleyin.',
      'SSD üretici yazılımı (Kingston SSD Manager, Samsung Magician vb.) veya CrystalDiskInfo ile S.M.A.R.T. sağlık yüzdesini kontrol edin.',
      'Disk değişimi için hazırlık yapın; sistem kurulumunu riskli diske bırakmayın.',
    ],
  },
  {
    id: 'KB-DISK-51-153',
    title: 'Disk Event ID 11, 51 & 153 — G/Ç Zaman Aşımı ve Denetleyici Hatası',
    component: 'DISK',
    categories: ['DISK_IO_DEGRADATION', 'WHEA_HARDWARE_ERROR'],
    eventIds: [11, 51, 153],
    keywords: ['disk', '11', '51', '153', 'nvme', 'sata', 'io', 'donma', 'takılma'],
    severity: 'WARNING',
    plainExplanation:
      'Disk ile anakart arasındaki veri aktarımında gecikme veya yeniden deneme hataları oluştu. Sistem ara sıra birkaç saniye tamamen kilitleniyormuş gibi tepki verebilir.',
    technicalRootCause:
      'NVMe/SATA kontrolcü zaman aşımı, gevşek SATA/güç kablosu, aşırı ısınan M.2 SSD kontrolcüsü veya sürücü güç yönetimi (APST) çakışması.',
    recommendedActions: [
      'SATA disk kullanıyorsanız veri ve güç kablolarını kontrol edin/değiştirin.',
      'M.2 NVMe SSD’nizde soğutucu yoksa sıcaklık değerini kontrol edin.',
      'Yönetici komut isteminde "chkdsk C: /scan" ile dosya sistemi bütünlüğünü doğrulayın.',
    ],
  },
  {
    id: 'KB-DISK-CAPACITY-IO',
    title: 'Yüksek SSD Doluluğu (%85+) ve Disk G/Ç Doygunluğu',
    component: 'DISK',
    categories: ['DISK_IO_DEGRADATION'],
    eventIds: [],
    keywords: ['disk', 'doluluk', 'kapasite', 'ssd', 'alan', 'yavaş', '85%', '90%', 'iops'],
    severity: 'WARNING',
    plainExplanation:
      'Disk doluluk oranınız %85 üzerine çıkmış veya disk okuma/yazma trafiği doygunluğa ulaşmış. SSD’ler boş alan azaldıkça yazma performansını kaybeder ve daha hızlı aşınır.',
    technicalRootCause:
      'SSD SLC önbelleğinin daralması ve Garbage Collection / Wear Leveling algoritmalarının yeterli boş blok bulamaması sonucu I/O kuyruk gecikmesinin (queue depth) artması.',
    recommendedActions: [
      'SSD performansını ve ömrünü korumak için disk doluluğunu %80 altında tutmaya çalışın (gereksiz büyük dosyaları veya önbellekleri temizleyin).',
      'Windows Disk Temizleme / Depolama Akıllı Özellikleri ile geçici güncelleme kalıntılarını silin.',
    ],
  },
  {
    id: 'KB-STORAGE-129',
    title: 'Depolama isteği zaman aşımına uğradı (129)',
    component: 'DISK',
    categories: [],
    eventIds: [129],
    keywords: ['129', 'stornvme', 'storahci', 'donma', 'zaman aşımı'],
    severity: 'WARNING',
    plainExplanation: 'Windows bir depolama isteğine zamanında yanıt alamadı. Bu sırada uygulamalar kısa süreliğine donabilir.',
    technicalRootCause: 'Depolama yükü, sürücü veya bağlantı sorunları incelenmeli. Tek olay disk arızasını kanıtlamaz.',
    recommendedActions: ['Önemli dosyalarını yedekle. Tekrarlanırsa disk sağlık raporunu ve üreticinin tanılama aracını kontrol et.'],
  },
  {
    id: 'KB-KERNEL-POWER-41',
    title: 'Kernel-Power Event ID 41 — Beklenmedik Güç Kesintisi / Yeniden Başlama',
    component: 'SYSTEM',
    categories: ['WHEA_HARDWARE_ERROR'],
    eventIds: [41],
    keywords: ['kernel-power', '41', 'güç', 'psu', 'kapanma', 'reset', 'ani kapanma'],
    severity: 'CRITICAL',
    plainExplanation:
      'Windows düzgün kapanmadan yeniden başladı. Bu kayıt tek başına güç kaynağı arızasını veya mavi ekranı doğrulamaz.',
    technicalRootCause:
      'Güç kesintisi, zorla yeniden başlatma veya sistem çökmesi olasıdır. BugCheck kaydı ve hata dökümü incelenmeli.',
    recommendedActions: [
      'Ani kapanmaların özellikle oyun/render gibi yüksek güç tüketimi sırasında olup olmadığını gözlemleyin.',
      'Çoklu priz veya uzatma kablosu yerine doğrudan duvar prizi / kaliteli akım korumalı priz ile test edin.',
      'Aynı anda ekran kartı + işlemci güç bağlantılarının PSU kapasitesini aşmadığından emin olun.',
    ],
  },
  {
    id: 'KB-BUGCHECK-1001',
    title: 'BugCheck Event ID 1001 — Mavi Ekran (BSOD) Sonrası Döküm Kaydı',
    component: 'SYSTEM',
    categories: ['WHEA_HARDWARE_ERROR'],
    eventIds: [1001],
    keywords: ['bugcheck', '1001', 'bsod', 'mavi ekran', 'minidump', 'çökme'],
    severity: 'CRITICAL',
    plainExplanation:
      'Sistem yakın zamanda kritik bir mavi ekran (BSOD) hatası nedeniyle kendini kapattı ve hata dökümü oluşturdu.',
    technicalRootCause:
      'Çekirdek modu sürücü çakışması, bellek bozulması veya düzeltilemeyen donanım kesmesi sonrası Windows kernel panic.',
    recommendedActions: [
      'C:\\Windows\\Minidump klasöründeki son döküm dosyasını inceleyerek hatayı tetikleyen sürücüyü belirleyin.',
      'Ekran kartı, ağ ve chipset sürücülerini güncelleyin.',
    ],
  },
  {
    id: 'KB-CPU-SATURATION',
    title: 'Uzun Süreli CPU Doygunluğu ve Yüksek Bağlam Değişimi',
    component: 'CPU',
    categories: ['CPU_SATURATION', 'MULTIVARIATE_ZSCORE'],
    eventIds: [],
    keywords: ['cpu', 'işlemci', '%100', 'yavaşlık', 'takılma', 'darboğaz'],
    severity: 'WARNING',
    plainExplanation:
      'İşlemci kullanımı uzun süredir çok yüksek seviyede. Arka planda çalışan bir işlem bilgisayarın diğer programlara yanıt vermesini geciktiriyor olabilir.',
    technicalRootCause:
      'Tüm mantıksal çekirdeklerin uzun süre %90+ dolulukta kalması ve yüksek bağlam değişimi (context switch) maliyeti.',
    recommendedActions: [
      'Yüksek CPU tüketen arka plan işlemlerini (güncelleme servisi, indeksleme, tarama veya takılı kalmış bir program) kontrol edin.',
      'Güç planının "Dengeli" veya "Yüksek Performans" modunda olduğunu ve işlemci soğutmasının yeterli kaldığını doğrulayın.',
    ],
  },
  {
    id: 'KB-MULTIVARIATE-ANOMALY',
    title: 'Çok Değişkenli İstatistiksel Anomali (Kişisel Taban Profilden Sapma)',
    component: 'SYSTEM',
    categories: ['MULTIVARIATE_ZSCORE'],
    eventIds: [],
    keywords: ['z-score', 'anomali', 'sapma', 'normal dışı', 'trend', 'çok değişkenli'],
    severity: 'WARNING',
    plainExplanation:
      'Bilgisayarınızın birden fazla donanım değeri (CPU, RAM, GPU sıcaklığı, disk hızı) kendi normal çalışma alışkanlığından aynı anda belirgin biçimde saptı. Bilinen bir hata kodu düşmese bile olağan dışı bir durum yaşanıyor.',
    technicalRootCause:
      'Kayan pencere çok değişkenli RMS Z-Score eşiğinin aşılması; bilinen imzalar dışındaki yeni bir kaynak tüketimi veya donanım davranışı değişimi.',
    recommendedActions: [
      'Olağan dışı bir yük (yeni kurulan program, oyun, Windows güncellemesi veya arka plan taraması) başlatıp başlatmadığınızı kontrol edin.',
      'Son 15 dakikalık grafiklerde hangi bileşenin eş zamanlı yükseldiğini inceleyin.',
    ],
  },
];
