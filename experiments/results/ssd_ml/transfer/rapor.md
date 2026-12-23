# Açık SSD ve NVMe verileriyle hibrit test

**Sonuç** — Canlı uyarı kurallarını korumak daha güvenli. Ek SSD verisi erken yakalama sayısını artırmadı. NVMe modeli ilk hata oluşumunu öngöremedi. Deneylerde hesap açılmadı, kullanıcıya ait kişisel bilgiler veya bilgisayar ölçümleri dışarı aktarılmadı.

## SATA SSD · sonraki yedi gün

[Alibaba DCBrain](https://github.com/alibaba-edu/dcbrain/tree/master/ssd_open_data) arşivindeki 18.387 arıza kaydı ve 31 Aralık 2019 tarihli 706.182 disk görüntüsü kullanıldı. Model ve anonim kimlikle eşleşen 3.459 disk referans grubundan çıkarıldı. Kullanılabilir sayaçları olan 18.377 arıza kaydı ile 702.723 referans kaydı kaldı. Referans grubu kesin sağlıklı kabul edilemez. Arıza anındaki SMART ile ileri tarihli tek bir kesit arasındaki fark veri toplama yönteminden de kaynaklanabilir.

Yardımcı ağaç modeli, SMART 5, 184, 187, 197 ve 199 sayaçlarının pozitiflik durumlarından arıza kaydına benzerlik öğrenir. Üretici modeli ve sınıf grupları eşit ağırlıktadır. Bu puan daha sonra günlük veriye eklenir. Arıza anındaki kaydı aynı diskin geçmiş ölçümü gibi kullanmadık.

[Backblaze Drive Stats](https://www.backblaze.com/cloud-storage/resources/hard-drive-test-data) arşivinden 2022 ikinci yarısında 380.041 izlenebilir disk-gün ve 10 arıza ile lojistik regresyon eğitildi. Eşikler 2023 ilk çeyreğinde seçildi. [Önceki yöntem](../yontem.md) ile aynı özellik dönüşümü, doğrulamada yarı yanlış alarm hedefi ve hibrit kurallar kullanıldı. Tarih aralıkları değiştiğinden önceki çalışmadaki yüzdelerle doğrudan kıyaslanmamalı.

Nisan–Eylül 2023 testinde 15 kayıtlı arızanın 13'ü değerlendirilebildi. Tahmin için uygun 476.129 disk-günün 41.422'sinde yeterli izlem yoktu. Gerçek arızalar tekil disk başına, alarmlar disk-gün başına sayıldı. Testin ikinci çeyreği önceki deneyde incelenmişti. Üçüncü çeyrek ilk kez indirildi. Yeni çeyrekte her iki hibrit de 7 arızadan 3'ünü yakaladı.

| Yöntem | Yakalanan | Yanlış alarm günü | Takibi eksik uyarı | Uyarılan disk |
|---|---:|---:|---:|---:|
| Uygulama kuralı, kısmi girdiler | 0/13 | 6.029 | 804 | 135 |
| Yerel model veya yerel hibrit | 6/13 | 8.066 | 581 | 236 |
| Alibaba destekli model veya hibrit | 6/13 | 8.137 | 560 | 238 |

Model ve hibrit bu eşiklerde aynı toplamları verdi. Ek veriyle yakalanan altı arızanın üçü 7 gün, ikisi 4 gün, biri 1 gün önce işaretlendi. Windows sağlık verisi yok. Kural girdilerinin en az biri 136.830 disk-günde mevcut. Sadece bu satırlarda kural 0/12, iki hibrit de 6/12 arıza yakaladı. Uyarıların yedi gün içinde kayıtla eşleşmemesi bakım ihtiyacını dışlamaz.

**Ek filo deneyi** — Test sonuçlarını gördükten sonra her gün kuralın ürettiği uyarı sayısıyla ve bunun aşağı yuvarlanmış yarısıyla en yüksek puanlı diskleri seçtik. Artan hata sayaçları korundu. İki hibrit de tam kotada 5/13 arıza ve 6.202 yanlış alarm günü, yarım kotada 4/13 arıza ve 3.059 yanlış alarm günü verdi. Bu tek bilgisayarda uygulanabilen sabit bir eşik değildir. Ayrı veriyle doğrulama gerekir.

## NVMe · sonraki kullanıcı raporu

[Linux Hardware SMART](https://github.com/linuxhw/SMART) gönüllülerden gelen ölçümler içerir. Dört arşivde aynı model ve benzersiz anonim dosya anahtarı üzerinden eşleştirme yapıldı. Yinelenen anahtarlar, tarih ilerlemeyen çiftler, ilk raporda kritik uyarı veya başarısız test bulunanlar ve gerileyen çalışma saati ya da hata sayaçları dışlandı. Anahtar fiziksel kimlik garantisi sağlamaz. Yalnızca tekrar rapor gönderen disklerin seçilmesi örneklem yanlılığı yaratır.

Eğitimde 4.254, testte 3.249 farklı anahtar var. Kesişim yok. İki ayrı lojistik model ilk rapordaki 10 sayaçla sonraki raporda SMART sağlık testinin başarısız olmasını ve ortam hatası sayacının artmasını hedefler. Eğitimde sırasıyla 4 ve 46 olumlu örnek var. Eşikler eğitim içi grup dışı puanlarla kuralın uyarı sayısına göre seçildi. Test süresi 1–2.169 gün, ortanca 302 gün. Arızanın gerçekleştiği gün bilinmiyor. Başarısız SMART testi diskin çalışmayı tamamen durdurduğunu göstermez.

| Hedef | Kural | Model | Hibrit |
|---|---:|---:|---:|
| Sağlık testi başarısızlığı | 1/3 | 0/3 | 0/3 |
| Bu hedefle eşleşmeyen uyarı | 58 | 20 | 22 |
| Ortam hatası artışı | 15/37 | 15/37 | 15/37 |
| Bu hedefle eşleşmeyen uyarı | 44 | 27 | 35 |
| Başlangıçta sıfır hatadan ilk hataya | 0/22 | 0/22 | 0/22 |

Arşiv dönemleri ayrı olsa da rapor tarihleri çakışıyor. 14 Mayıs 2023 sınırıyla yapılan ek incelemede daha eski 2.798 eğitim ve daha yeni 2.835 test çifti kullanıldı. Üç yöntem de 26 sayaç artışının 11'ini buldu. İki başarısız sağlık testinin birini kural buldu, diğer yöntemler ikisini de kaçırdı. Tüm eğitimin son tarihinden sonraki yedi çiftte olay yoktu.

## Tekrar çalıştırma

Proje kökünden önce [bağımlılıklar ve backend](../yontem.md) hazırlanır. [Dosya özetleri](sources.sha256) ve [önceki arşiv özetleri](../archives.sha256) ile kaynak sürümleri kontrol edilebilir. Sadece yerel eğitimle oluşturulan joblib dosyaları yüklenmelidir.

```powershell
$py = '.venv/Scripts/python.exe'
foreach ($q in 'Q3_2022','Q4_2022','Q1_2023','Q2_2023','Q3_2023') {
    $p = "$env:TEMP/tez-$q.zip"
    if (-not (Test-Path $p)) { curl.exe -fSL "https://f001.backblazeb2.com/file/Backblaze-Hard-Drive-Data/data_$q.zip" -o $p }
    & $py experiments/ssd_extract.py $p
}
foreach ($n in 'ssd_failure_tag','smart_log_20191231') {
    curl.exe -fSL "https://raw.githubusercontent.com/alibaba-edu/dcbrain/master/ssd_open_data/$n.csv.zip" -o "$env:TEMP/tez-$n.zip"
}
$archives = @{
    'tez-linuxhw-2022'='441abcf014de58bff441051b961e4a10bb952cc4'
    'tez-linuxhw-2023'='f5c6f92a7cfbbc4cf6a229de6bf04a071da38662'
    'tez-linuxhw-old'='5fe50bbfc72fcb2929b60d2162ab4e39d1f31c23'
    'tez-linuxhw'='cd6494d06b41f16820ff4268cb9edbb77565190e'
}
foreach ($file in $archives.Keys) {
    $rev = $archives[$file]
    curl.exe -fSL "https://codeload.github.com/linuxhw/SMART/zip/$rev" -o "$env:TEMP/$file.zip"
    & $py experiments/nvme_reports.py "$env:TEMP/$file.zip"
}
& $py experiments/ssd_transfer.py
& $py experiments/nvme_followup.py
& $py -m unittest discover -s experiments -p "test_*.py"
```

[SATA eğitim](development.json) · [SATA test](test.json) · [NVMe test](nvme.json) · [SATA kodu](../../../ssd_transfer.py) · [NVMe kodu](../../../nvme_followup.py)
