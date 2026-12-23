# Model deneyi v2

Önceki [deneyin](../README.md) test dönemleri ve cihazları sabit tutuldu. Daha önce görülmüş test dönemleri yeni bağımsız doğrulama sayılmaz. RAM eğitimi ve doğrulamasına 10.000 ek DIMM dahil edildi. Toplam 25.000 modülde 203.096.965 kayıt ve 278 bilet bulundu. Olay sayıları yalnızca teste aittir. Ölçümü eksik olaylar da kaçırılanlara dahildir.

| Deney | Önceki doğru / yanlış | %5 bütçesi doğru / yanlış | %0,5 bütçesi doğru / yanlış | Olay sayısı |
|---|---:|---:|---:|---:|
| RAM | 6 / 1.119 | 6 / 1.221 | 1 / 151 | 32 |
| CPU | 0 / 6.804 | 13 / 164.412 | 0 / 2 | 22 |
| GPU kayıtları | 1 / 24.054 | 0 / 6.196 | 0 / 8 | 17 |
| GPU sensörleri | 1 / 3.231 | 0 / 0 | 0 / 0 | 6 |

Bütçe, doğrulama kümesindeki olaysız gözlemlerin en fazla hangi oranında alarm üretilebileceğini belirler. Testte garanti vermez. Algoritma ve eşik seçiminde önce doğrulama dönemindeki yakalama sayısı, eşitlikte daha az yanlış alarm tercih edildi. GPU sensörlerinin sıfır yanlış alarmı hiçbir uyarı çıkarmadığı anlamına gelir. Eğitim için tüm pozitifler ve en çok 120.000 negatif kullanıldı. Haftalık özellikler önceki üç haftayla karşılaştırmayı, Summit sensörleri aynı yuvanın önceki gözlemlerinden farkı içeriyor. Ayrıntılar bileşen JSON dosyalarında bulunuyor.

## Fiziksel sıcaklıklar

[Marconi100](https://zenodo.org/records/7541722) IPMI sensörlerinde her makinenin son dört çeyrek saatlik verisi önceki 48 çeyrek saatteki en az 36 geçerli değere göre karşılaştırıldı. Her sensör grubu için en sıcak birimin 15 dakikalık ortalaması kullanıldı. Hedef önceki saat normal durumdayken gelecek saat içinde Nagios değerinin 2 olmasıdır. Gelecek saatte eksik veya 0 ve 2 dışı durum bulunan örnekler çıkarıldı. Ortak kesintiler birden fazla makineyi etkileyebilir. Sayılar birbirinden bağımsız fiziksel arızalar olarak yorumlanamaz.

17.tar üzerinde Ekim 2021 öncesi eğitim, Ekim–Aralık 2021 doğrulama, 2022 test olarak ayrıldı. Birleşik Extra Trees modeli 129 olayın 14'ünü yakaladı. 37.tar içindeki farklı 15 makinenin 2022 kayıtlarında aynı model 105 olayın 9'unu yakaladı ve 1.463 yanlış alarm verdi. Aynı merkez ve dönem kullanıldığından dış geçerlilik sınırlı. CPU ve GPU ikilisi bu grupta 0/105 yakaladı ve 241 yanlış alarm verdi. Windows tarafında PC sensörleri sunucu ölçümlerinden farklıdır. Aynı bilgisayarın dakika özetleri üzerinden hesaplanan bu sonuçlar yalnızca deneysel gözlem için kullanılır. Bildirimler mevcut yerel kurallarla çalışır.

## Tekrar çalıştırma

Önceki deneyin bağımlılıkları ve dosyaları gerekir. SmartMem arşivinin ilk 2.065.955.606 baytı yeterlidir. Zenodo 7541722 kaydından 17.tar ve 37.tar dosyalarını geçici klasörde sırasıyla tez-m100.tar ve tez-m100-external.tar adıyla kullanın. Eğitim betiği uygulamanın thermal-weights.ts dosyasını yeniden üretir. Paralel ağaç hesapları ve eşik eşitlikleri küçük sayısal farklar doğurabilir.

```powershell
.venv/Scripts/python.exe -c "from experiments.smartmem_days import main; main(25000)"
.venv/Scripts/python.exe experiments/compare_components.py
.venv/Scripts/python.exe experiments/thermal_transfer.py
.venv/Scripts/python.exe experiments/verify_thermal.py
.venv/Scripts/python.exe experiments/test_component_forecast.py
.venv/Scripts/python.exe experiments/test_thermal_transfer.py
.venv/Scripts/python.exe -m unittest discover -s collector
npm.cmd --prefix backend test
```
