# SSD erken uyarı deneyinin yöntemi

## Kaynak ve kapsam

[Backblaze Drive Stats](https://www.backblaze.com/cloud-storage/resources/hard-drive-test-data) arşivinden günlük disk ölçümleri ve işletmecinin arıza işareti kullanıldı. [2023 ilk yarı raporunda](https://www.backblaze.com/blog/ssd-edition-2023-mid-year-drive-stats-review/) açıklandığı gibi SSD'ler sunucuların açılış diski olarak kullanılıyor. Günlük ve geçici dosyalar da buralara yazılıyor. Arıza kaydı fiziksel arıza nedeninin laboratuvarda doğrulandığı anlamına gelmiyor.

[2026 üçüncü çeyrek raporuna](https://www.backblaze.com/blog/backblaze-drive-stats-for-q3-2026/) göre bu arşiv NVMe ölçümlerini kapsamıyor. Model adı açık olan SATA aileleri [çıkarma kodunda](../../ssd_extract.py) listelendi. Sanal diskler ve genel ad taşıyan sürücüler kapsam dışında. Bu seçim tüm SSD'leri temsil etmiyor.

[Alibaba'nın NVMe arşivi](https://tianchi.aliyun.com/dataset/128972) ve [ilgili çalışma](https://www.usenix.org/conference/atc22/presentation/lu) incelendi. Sağlıklı ve arızalı disklerin anlık SMART görüntülerini karşılaştırmak yedi gün önceden tahmini kanıtlamaz. [SNIA'nın arşiv duyurusunda](https://www.snia.org/sites/default/files/snia-matters/2024-February-SNIA-Matters.html) geçen NVMe verisi bu eğitime girmedi.

## Karar ve ölçüm

- Her gün sonunda, o gün arızalanmamış disk için sonraki 1–7 gün içinde ilk arıza aranır. Günlük kayıtların arızaya kadar veya arıza yoksa yedinci güne kadar eksiksiz olması gerekir. Eksik takip, negatif örnek yapılmaz. Arızalı gün ve sonrasındaki satırlar girdiye alınmaz.
- Seri numarası ve model yalnızca kayıt eşleştirme ve grup ayrımı içindir. Özellikler o günün SMART değerleri ve geriye doğru 1 ve 7 günlük farklardır. Eksikler model girdisinde sıfırla doldurulur. İşaret korunarak logaritmik dönüşüm ve üst sınır uygulanır. Üreticiler arası sayaç anlamları değişebildiğinden sonuçlar başka donanıma doğrudan taşınamaz.
- [Uygulamadaki diskSummary](../../../backend/src/telemetry/reliability.service.ts) fonksiyonu, alanların eşik altında ve üstünde olduğu kombinasyonlarla çalıştırılır. [SMART 187](https://raw.githubusercontent.com/smartmontools/smartmontools/master/smartmontools/drivedb.h) pozitifliği hata sayacı için yaklaşık gösterge olarak kullanılır. Yalnızca Crucial CT250MX500SSD1 için 0–100 aralığındaki ham 202 değeri aşınma kabul edilir. Windows sağlık durumu ve doğrudan işletim sistemi hata sayaçları arşivde yoktur. Bazı modellerde ikisi de okunamadığından kural sessiz kalır. Bu nedenle kuralın en az bir girdisinin gözlenebildiği alt küme ayrıca ölçülür.
- Model L2 düzenlemeli lojistik regresyondur. Puan kalibre edilmiş arıza olasılığı değildir. Hibrit yöntemde uygulama uyarısı varsa modelin logit puanına ln(4) eklenir. Bu çarpan deneysel bir tercihtir. Bir gün öncesine göre hata sayacı artmışsa veya kritik bayrak varsa uyarı eşikten bağımsız verilir.
- Eğitim 2022 son çeyreği ve 2023 ilk çeyreğidir. Eğitim dönemindeki ek grup testinde beş disk grubundan üçü öğrenme, biri eşik seçimi, biri sınama için dönüşümlü kullanılır. Erken denemede grup dışı puanlarla eşik belirlenip 2023 ikinci çeyreğine uygulanır. Nihai eşikler 2023 ikinci çeyreğinde, bilinen negatif günlerdeki yanlış uyarı sayısını kuralın yarısıyla sınırlayacak biçimde seçilir. Kritik uyarılar bu bütçeyi aşabilir. Nihai test 2025 son çeyreğinden 2026 üçüncü çeyreğinin sonuna kadardır. Zaman testinde aynı disk sonraki tarihte yeniden görülebilir.
- Yakalama oranının paydası en az bir değerlendirilebilir ön ölçümü olan arızalı disklerdir. Her arıza yalnızca bir kere sayılır. Uyarı isabetinin paydası izlenebilen uyarı günleridir. Yanlış alarm günü, sonraki yedi günde kayıtlı arıza görülmeyen uyarılı disk-gündür. Bu, bakım uyarısının gereksiz olduğunu ispatlamaz. Aynı disk birden çok yanlış alarm günü oluşturabilir.
- Ek bildirim deneyinde kesintisiz uyarı dizisinde ilk gün ve yedi günde bir hatırlatma yapılır. Yeni hatalar ve kritik bayraklar bekletilmez. Bu yalnızca bildirim sıklığını değiştirir. Çeyrek bazındaki ayrı hatırlatma simülasyonları her çeyreğe boş geçmişle başlar.
- HDD ek karşılaştırması önceki 2013 modelini kullanır. Eşikler 2013 disk grupları dışındaki puanlardan seçilir. SMART 197 veya 198 artışı varsa pozitif sektör uyarısı korunur. 2014 sonuçları önceki çalışmadan bilindiği için bu ek karşılaştırma keşif amaçlıdır. Birimi disk-haftadır.

## Tekrar çalıştırma

Proje kökünde Python 3.13, [sabitlenmiş bağımlılıklar](../../requirements-hdd.txt), SciPy 1.16.3, Node ve derlenmiş backend kullanıldı. Arşiv ve ara CSV'ler geçici dizindedir. Yalnızca kendi oluşturduğunuz güvenilir joblib dosyalarını yükleyin.

```powershell
$py = ".venv/Scripts/python.exe"
& $py -m pip install -r experiments/requirements-hdd.txt scipy==1.16.3
npm --prefix backend run build
foreach ($q in 'Q4_2022','Q1_2023','Q2_2023','Q4_2025','Q1_2026','Q2_2026','Q3_2026') {
    $zip = "$env:TEMP/tez-$q.zip"
    if (-not (Test-Path $zip)) {
        curl.exe -fSL "https://f001.backblazeb2.com/file/Backblaze-Hard-Drive-Data/data_$q.zip" -o $zip
    }
    & $py experiments/ssd_extract.py $zip
}
& $py experiments/test_ssd.py
& $py experiments/train_ssd.py
& $py experiments/train_ssd.py --test-only
```

[HDD deneyini](../hdd_ml/rapor.md) hazırladıktan sonra ek karşılaştırma için `.venv/Scripts/python.exe experiments/hdd_hybrid.py` çalıştırılır.

## NVMe girdi biçimi

Gelecek gerçek veriler için `experiments/train_ssd.py --nvme train.csv valid.csv test.csv` ayrı çıktı dizini kullanır. Günlük CSV başlığı aşağıdaki gibidir.

```csv
date,drive,model,failure,errors,critical,wear,spare,hours,temperature,unsafe_shutdowns
```

Tarihler YYYY-MM-DD olmalıdır. Aynı anonim sürücü kimliği korunmalı, sağlıklı günler ve arızalı gün birlikte bulunmalıdır. Yalnızca gerçek olay gününde failure=1 olmalıdır. errors ortam hatalarının birikimli sayısıdır. critical NVMe kritik uyarı bayrağıdır. wear tüketilen dayanım yüzdesidir. Üç dönem çakışmamalıdır. Biçim testi yapay örnekle çalışır ve gerçek başarı sonuçlarına dahil edilmez.
