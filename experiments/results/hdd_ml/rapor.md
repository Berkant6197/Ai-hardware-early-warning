# HDD arızasını bir hafta içinde öngörme

2013 verisiyle eğitilen model 2014 yılında aynı haftalık uyarı sayısıyla **201 ek arızayı** yakaladı. Ancak geçmişte görülmeyen disk grubunda 13 arıza daha az yakaladı. Bu nedenle mevcut uygulamanın uyarı kuralı korunuyor.

## Deney

[Backblaze Drive Stats](https://www.backblaze.com/cloud-storage/resources/hard-drive-test-data) günlük kayıtları kullanıldı. Hedef, ölçüm gününden sonraki 1–7 gün içinde Backblaze'in kaydettiği arıza. O gün arızalı diskler ve SMART 197 ile 198 alanlarının ikisi de eksik olanlar değerlendirme dışında. Arıza yoksa yedinci gün aynı disk görülmek zorunda. Takibi eksik olanlar sağlıklı sayılmadı. Her yılın ilk gününden (2013 için ilk kayıt 10 Nisan) başlayarak haftada bir karar verildi. Yıl sonunda yedi gün izlenemeyen haftalar alınmadı.

Mevcut kural SMART 197 veya 198 ham değeri pozitifse uyarıyor. HistGradientBoostingClassifier disk modelini, SMART 1, 5, 9, 194, 197, 198 değerlerini, bir ve yedi günlük farklarını ve 5, 197, 198 için pozitiflik işaretlerini kullanıyor. Seri numarası ve tarih girdiler arasında yok. Eksik geçmiş değerleri boş bırakıldı. Model skoru bir sıralama ölçüsü, kalibre edilmiş arıza olasılığı olarak yorumlanmamalı.

2013'te beş gruplu çapraz doğrulama yapıldı. Seri numarası ve model çiftiyle tanımlanan her disk tek gruba girdi. Diğer gruplarda sonraki tarihler bulunabileceğinden 2013 sonucu ileri tarih performansını ölçmez. Son model 2013'te sonucu bilinen 671.417 disk-hafta ile eğitildi. 2014 verisi yalnızca test için kullanıldı. 2014'teki 47.649 diskin 20.562'si 2013 değerlendirme satırlarında yoktu. Bu alt grup yeni üretilmiş disk veya yeni model anlamına gelmiyor.

## Aynı haftalık uyarı sayısında sonuçlar

Her hafta eski kural kaç uyarı verdiyse modelin en yüksek puanlı o kadar diski seçildi. Alt grup kendi içinde yeniden sıralandı. Eşit puanlar sabit tohumla çözüldü. Sonucu sonradan belirsiz kalan kayıtlar sıralamaya dahil edildi, başarı hesaplarına girmedi.

| Veri ve yöntem | Yakalanan / arıza | Yakalama | Yanlış pozitif oranı | Uyarıların doğrulanma oranı | Yanlış alarm | Takibi eksik uyarı |
|---|---:|---:|---:|---:|---:|---:|
| 2013 kural | 237 / 675 | %35,11 | %2,53 | %1,38 | 16.997 | 699 |
| 2013 model | 439 / 675 | %65,04 | %2,49 | %2,56 | 16.692 | 802 |
| 2014 kural | 887 / 2.153 | %41,20 | %1,56 | %3,10 | 27.745 | 458 |
| 2014 model | 1.088 / 2.153 | %50,53 | %1,53 | %3,85 | 27.162 | 840 |
| 2014 geçmişte görülmeyenler, kural | 64 / 243 | %26,34 | %0,24 | %5,01 | 1.214 | 18 |
| 2014 geçmişte görülmeyenler, model | 51 / 243 | %20,99 | %0,21 | %4,58 | 1.063 | 182 |

Yakalama, arızaların ne kadarına önceden uyarı verildiğini gösterir. Yanlış pozitif oranının paydası arızasız haftalardır. Doğrulanma oranının paydası sonucu bilinen uyarılardır. Aynı disk birden çok hafta uyarı alabilir. 2013'te 25.597, 2014'te 11.928 disk-haftanın sonucu bilinmiyor. Özellikle alt grupta modelin daha fazla takipsiz uyarısı olması karşılaştırmayı etkileyebilir.

2014'te her iki yöntem 29.090'ar uyarı verdi. Model kuralın kaçırdığı 370 arızayı buldu, kuralın bulduğu 169 arızayı kaçırdı. Modelin yakaladığı arızalardan 215'i uyarıdan bir gün, 175'i iki gün, **698'i üç ila yedi gün** sonra kaydedildi. Bu süre kayıt tarihine göredir. Sistemin arızayı önleyebileceğini kanıtlamaz.

Yakalama farkı için yaklaşık %95 güven aralıkları, arızalı diskler üzerinden eşleştirilmiş 2.000 bootstrap tekrarıyla hesaplandı. Tahminler sabit tutuldu. Aralıklar yeniden eğitim ve farklı ortamlara geçiş belirsizliğini içermiyor.

- 2013 çapraz doğrulama +29,93 yüzde puan [+26,07, +33,78]
- 2014 ileri tarih testi +9,34 yüzde puan [+7,20, +11,47]
- 2014 geçmişte görülmeyen diskler −5,35 yüzde puan [−9,88, −0,82]

## Tek bilgisayarda kullanım sınırı

Haftalık sıralama bir disk filosu gerektiriyor. Tek disk için ayrıca 2013 çapraz doğrulama puanlarından eski kuralın toplam uyarı oranına göre sabit eşik seçildi (0,00352591). 2014'te bu eşik 1.235 arızayı yakaladı (%57,36) ancak 39.512 uyarı üretti. Yanlış alarm sayısı 37.184'e çıktı. Geçmişte görülmeyen disklerde 2.140 uyarıyla 64 arıza bulundu. Kural aynı sayıda arızayı 1.296 uyarıyla buldu.

Bu veriler eski veri merkezi HDD'lerine ait. Ev tipi NVMe SSD, PSU, batarya veya mavi ekran için başarı ölçülmedi. Kalan fiziksel ömür hesaplanmadı. Canlı kullanımdan önce güncel hedef donanımda bağımsız test ve uyarı sıklığı değerlendirmesi gerekiyor.

## Yeniden çalıştırma

Proje kökünden PowerShell ve Python 3.13 ile çalıştırılır. Hazırlanan NPZ ara dosyaları geçici dizinde tutulur. Eğitim çıktıları bu klasörde yenilenir. Yalnızca kendi ürettiğiniz güvenilir joblib dosyasını yükleyin.

```powershell
$py = ".venv/Scripts/python.exe"
& $py -m pip install -r experiments/requirements-hdd.txt
foreach ($year in 2013,2014) {
    $zip = "$env:TEMP\tez-backblaze-$year.zip"
    Invoke-WebRequest "https://f001.backblazeb2.com/file/Backblaze-Hard-Drive-Data/data_$year.zip" -OutFile $zip
    Get-FileHash $zip
    & $py experiments/drive_windows.py $zip
}
& $py experiments/test_drive_model.py
& $py experiments/train_drive_model.py
& $py experiments/train_drive_model.py --test-only
```

Kullanılan ZIP arşivlerinin SHA-256 değerleri

- 2013 `7F5A53E79B16E695B4B034955806BB3BB194534B169F6ECA460DFD3DC48096FE`
- 2014 `A16AE31AB9B5AC73FCD64554E4D4D49CDBCD2A22BCAE73BCEBCF0426CE859EF5`

[2013 ölçümleri](2013.json) · [2014 ölçümleri](2014.json) · [Eğitim kodu](../../train_drive_model.py) · [Veri hazırlama](../../drive_windows.py)
