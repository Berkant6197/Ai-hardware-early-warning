# RAM, işlemci ve ekran kartı için erken uyarı deneyi

Bu deneyde kişisel bilgisayardan veri aktarılmadı. Modeller yalnızca araştırma için kaydedildi. Test makineleri sunucu ve süper bilgisayarlardır. Sonuçlar ev bilgisayarındaki arıza olasılığını, mavi ekran riskini veya kalan ömrü ölçmez.

| Hedef ve test dönemi (UTC, bitiş hariç) | Model | Basit kural | Yanlış alarm / olaysız pencere | Ön veri eksik |
|---|---:|---:|---:|---:|
| RAM arıza kaydı, 29 Nisan – 27 Mayıs 2024 | 6/32 (%18,75) | 7/32 | 1.119/26.629 (%4,20) | 13 |
| CPU L2/L3 ölümcül hata, 18 Kasım – 30 Aralık 2005 | 0/22 (%0) | 0/22 | 6.804/343.812 (%1,98) | 3 |
| GPU ilk Xid 48, 16 Ocak – 31 Temmuz 2022 | 1/17 (%5,88) | 0/17 | 24.054/448.024 (%5,37) | 10 |
| GPU Xid 48 sensör karşılaştırması, Ocak 2022 | 1/6 (%16,67) | 1/6 | 3.231/27.569 (%11,72) | 1 |

Olay yakalama oranı, doğru alarmların tüm hedef olaylara oranıdır. Örneğin RAM için 1.125 alarmın sadece 6'sı gerçekleşen bir arızaya karşılık geldi (%0,53). GPU sensörlerinde basit sıcaklık kuralı da bir olayı yakaladı ve 1.452 yanlış alarm verdi. Modelleri kullanıcıya bildirim göndermek için önermiyoruz. GPU deneyleri aynı kaynaktan geldiği ve örnekleme yöntemleri farklı olduğu için oranlar birleştirilemez.

## Yöntem

- [SmartMem](https://zenodo.org/records/15516113) arşivinde dosya sırasına göre ilk 15.000 A tipi bellek modülü kullanıldı. Her dosyanın CRC değeri doğrulandı. Ocak–Mayıs 2024 içinde 117.099.543 hata kaydı ve 166 arıza bileti bulundu. Tam arşiv veya rastgele örneklem kullanılmadı. Hedef ilk bilet zamanıydı. Sıcaklık veya watt ölçümü yoktu.
- [BGL](https://huggingface.co/datasets/logfit-project/BGL) için R ile başlayan düğümlerde KERNMC ve FATAL etiketli L2/L3 machine check olayları seçildi. Girdiler arasında önbellek parite düzeltmeleri ve ciddi günlük kayıtları yer aldı. İşlemci değişimi doğrulanmadı. Bu deney CPU sıcaklık sensörlerini test etmedi.
- [ClusterWise mini](https://huggingface.co/datasets/MachaParfait/ClusterWise_mini) içindeki failures.csv kayıtlarında makine ve kart yuvası eşleştirildi. [NVIDIA Xid 48](https://docs.nvidia.com/deploy/xid-errors/latest/analyzing-xid-catalog.html) düzeltilemeyen çift bit bellek hatasıdır. Yuva kimliği fiziksel kart değişimini ayırt edemez. Ağustos 2022 sonrasındaki uzun kayıt boşluğu yüzünden haftalık GPU analizinde 6 Ağustos ve sonrası çıkarıldı.
- Haftalık deneylerde ilk yedi gün geçmiş oluşturdu. Tam haftalar zaman sırasıyla yaklaşık %60 eğitim, %20 doğrulama ve %20 teste ayrıldı. Aynı makinenin geçmişi eğitimde bulunabilir. Her hafta başında yalnızca önceki 28 güne kadar olan günlük sayımlar kullanıldı. Hedef takip eden yedi gün içinde ilk olaydı. Son 28 günde hiç kayıt olmayan cihazlar puanlanmadı. Bu cihazlardaki test olayları kaçırılanlara dahil edildi. Olaysız payda yalnızca gözlenen cihaz-haftaları kapsar. Kayıt yokluğu sağlıklı çalışmayı kanıtlamaz.
- [ClusterWise](https://huggingface.co/datasets/MachaParfait/ClusterWise) sensör deneyi olay görülen günleri seçti. Sensör zamanları UTC kabul edildi. 35 adaydan 17 Ağustos 2020 kaynağı boştu. 34 pencerede olaydan en az beş dakika önce kapanan son tam Parquet satır grubunun son on dakikası kullanıldı. Aynı yuva numarasındaki kartlar için en az 30 ölçümden güç, çekirdek ve bellek sıcaklıklarının ortalama, standart sapma, maksimum, ilk ve son değerleri çıkarıldı. Hedef takip eden bir saatteki Xid 48 idi. Aynı kart farklı günlerde tekrar sayılabilir. 2020 eğitim, 2021 doğrulama, 2022 test için kullanıldı. Testte ölçümü bulunan beş vakadan biri 1.275 saniye öncesinden yakalandı. Ölçümü olmayan altıncı vaka kaçırıldı. Olay zamanına göre seçilmiş bu küçük örneklem sürekli izleme başarısını göstermez.
- Dört ayrı HistGradientBoostingClassifier modeli sınıf ağırlıkları dengelenerek eğitildi. Her yöntemin eşiği doğrulamada olaysız pencerelerin en fazla %5'ine alarm verecek şekilde seçildi. Eşit puanlar eşik üstüne alınmadı. Basit kural haftalık toplam kayıt sayısını veya GPU ortalama çekirdek sıcaklığını kullandı. Test dönemi dağılımı değişebildiği için yanlış alarm oranı %5'i aşabilir. Ayrıntılar [metrics.json](metrics.json) dosyasındadır. Model puanları kalibre edilmiş olasılık değildir.

## Tekrarlama

Windows PowerShell ile proje kökünde, experiments/requirements-hdd.txt bağımlılıklarına ek olarak duckdb 2.0.1 ve pyarrow 27.0.0 kullanıldı. İlk dört indirme yalnızca kaynaklar geçici dizinde yoksa gerekir. RAM için kısmi ZIP bilinçli olarak yalnızca gerekli dosyaları kapsar. GPU pencereleri ayrıca internetten indirilir.

```powershell
curl.exe -fsSL --range 0-1181479742 'https://zenodo.org/records/15516113/files/Smartmem_dataset.zip?download=1' -o "$env:TEMP/tez-smartmem.zip"
curl.exe -fsSL https://huggingface.co/datasets/logfit-project/BGL/resolve/main/data/train-00000-of-00002.parquet -o "$env:TEMP/tez-bgl-0.parquet"
curl.exe -fsSL https://huggingface.co/datasets/logfit-project/BGL/resolve/main/data/train-00001-of-00002.parquet -o "$env:TEMP/tez-bgl-1.parquet"
curl.exe -fsSL https://huggingface.co/datasets/MachaParfait/ClusterWise_mini/resolve/main/failures.csv -o "$env:TEMP/tez-gpu-failures.csv"
.venv/Scripts/python.exe experiments/smartmem_days.py
.venv/Scripts/python.exe experiments/summit_windows.py
.venv/Scripts/python.exe experiments/test_component_forecast.py
.venv/Scripts/python.exe experiments/component_forecast.py
```
