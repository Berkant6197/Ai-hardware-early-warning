# SSD uyarıları ve hibrit model

**Karar** — Canlı uyarıları koru. Hibrit sistem daha az uyarı veriyor. Yeni kayıtlarda arızaları kaçırıp kaçırmadığını ölçmek için yeterli etiket yok. Uygulamanın uyarıları değiştirilmedi.

## Güncel SATA SSD testi

[Backblaze](https://www.backblaze.com/cloud-storage/resources/hard-drive-test-data) arşivinde 1 Ekim 2025 – 30 Eylül 2026 döneminde 19 modelden 2.968 disk ve 1.044.852 günlük kayıt seçildi. 24.644 kayıt için izlem eksik. Seçilen disklerde arıza etiketi sayısı sıfır. Dolayısıyla **yakalama oranı hesaplanamıyor**. Her yöntem aynı ölçümleri gördü. Uyarı günü, bir diskin bir günde uyarı üretmesi anlamına geliyor.

| Yöntem | Uyarı günü | Uyarılan disk | 7 günlük izlemi tam ve arıza kayıtsız uyarı günü | Haftalık hatırlatmayla toplam bildirim |
|---|---:|---:|---:|---:|
| Uygulama kuralı, kısmi girdiler | 14.428 | 159 | 14.064 | 2.419 |
| Makine öğrenmesi | 844 | 35 | 784 | 445 |
| Hibrit | 1.110 | 51 | 1.003 | 571 |

Hibrit yöntemde toplam uyarı günü %92,3 azaldı. Bu farkın tamamını gereksiz uyarıların elenmesine bağlayamayız. En az bir kural girdisinin mevcut olduğu 372.566 disk-günle sınırlandığında sırasıyla 14.428, 819 ve 1.085 uyarı günü görüldü. Kural için Windows sağlık bilgisi yoktu. SMART 187 hata sayacı ve bazı disklerdeki aşınma değeriyle yaklaşık karşılaştırma yapıldı.

## Gerçek arızalarla tarihsel deney

2022 son çeyreği ve 2023 ilk çeyreğinde 2.534 disk, sonucu bilinen 392.963 disk-gün ve 12 arıza ile model eğitildi. 11 Aralık 2022 için yinelenen 2.383 özdeş satır tekilleştirildi. Eğitim dönemi içinde diskler ayrılarak yapılan beş gruplu sınamada kural 2, model 0, hibrit 1 arıza yakaladı.

2023 ikinci çeyreğinde 8 arızadan 6'sının önceki günlere ait kullanılabilir ölçümleri vardı. Aşağıdaki ilk iki hibrit deneme aynı altı olay üzerindedir.

| Karar | Yakalanan | Yanlış alarm günü | Haftalık hatırlatmayla yakalanan | Hatırlatmayla yanlış alarm günü |
|---|---:|---:|---:|---:|
| Kural | 0/6 | 1.352 | 0/6 | 216 |
| Önceki dönemden gelen model eşiği | 4/6 | 2.524 | 4/6 | 476 |
| Önceki dönemden gelen hibrit eşik | 4/6 | 2.527 | 4/6 | 479 |
| Bu dönemde ayarlanan model eşiği | 1/6 | 676 | 1/6 | 181 |
| Bu dönemde ayarlanan hibrit eşik | 1/6 | 676 | 1/6 | 181 |

İlk eşik daha fazla arıza yakaladı ve yanlış uyarıları artırdı. Son iki satır eşik seçimi için kullanılan veriye aittir. Bağımsız başarı ölçümü olarak kullanılamaz. Yeni dönemde önceki hibrit eşik 9.842 uyarı günüyle 210 diske ulaştı. Daha sıkı eşik 51 diske ulaştı. Az sayıdaki arıza nedeniyle eşik seçimi kararsız. Yalnızca tekrarları seyrekleştirmek de bildirim yükünü azaltabiliyor.

## Önceki HDD çalışmasına ek deney

2013 verisinden sabit eşikler seçildi. 2014'te 2.153 arıza üzerinde aşağıdaki sonuçlar elde edildi. Önceki raporda haftalık kota uygulanmıştı. Bu deneyde her disk için sabit eşik var.

| Yöntem | Yakalanan arıza | Yakalama | Yanlış alarm haftası |
|---|---:|---:|---:|
| Kural | 887 | %41,20 | 27.745 |
| Model | 1.015 | %47,14 | 23.218 |
| Hibrit | 1.085 | %50,39 | 24.969 |

Hibrit kuraldan 198 fazla arıza yakaladı. Yanlış alarm sayısı 2.776 azaldı. 2013'te görülmeyen disklerde kural 64/243, hibrit 56/243 arıza yakaladı. Bu sonuçları NVMe'ye taşımak için kanıt yok.

## Sınırlar ve dosyalar

[Backblaze'in açıklamasına](https://www.backblaze.com/blog/backblaze-drive-stats-for-q3-2026/) göre NVMe kayıtları arşive dahil değil. NVMe veri okuma ve test yolu hazırlandı. Gerçek NVMe arıza geçmişiyle eğitim ve doğrulama yapılmadı. Kişisel bilgi gönderilmedi.

[Yöntem ve tekrar çalıştırma](yontem.md) · [Eğitim ve doğrulama ölçümleri](sata/development.json) · [İleri tarih testi](sata/test.json) · [HDD testi](hdd_comparison.json) · [Arşiv sağlama toplamları](archives.sha256)
