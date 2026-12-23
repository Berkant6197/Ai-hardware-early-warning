# Forum başlıklarında belirti eşleştirme

Technopat Sosyal’in açık arama sonuçlarından 161 benzersiz konu bağlantısı seçildi. Girdi, konu adresindeki başlığın noktalama ve Türkçe karakterler sadeleştirilmiş biçimidir. Kullanıcı adı, mesaj metni ve çözüm içeriği kullanılmadı. Etiketler başlıktaki belirtiye göre elle verildi. Donanım arızası servis tarafından doğrulanmış sayılmadı. Örneklem tek bir siteye ve hedefli aramalara dayandığından günlük kullanıcı sorularını temsil etmeyebilir.

## Deneyin tekrarı

Proje kökünde Python 3.13, scikit-learn 1.7.2, NumPy ve kurulu backend bağımlılıklarıyla çalıştırılır.

```powershell
.venv/Scripts/python.exe experiments/train_forum.py
npm.cmd --prefix backend test
node experiments/test_forum.cjs
```

Bağlantı ve etiketler forum_cases.tsv dosyasındadır. forum_split.json içindeki scores alanı yalnız test kayıtlarında yer alır. Eğitimde kullanılmayan 42 başlığın ayrı ayrı sonuçları forum_predictions.json içindedir. Eğitim ve test grupları oluşturulurken sayılar sıfıra indirgenmiş, SequenceMatcher benzerliği en az 0,83 olan başlıklar aynı grupta tutulmuştur. StratifiedGroupKFold ile dört bölümden ilk bölüm test için ayrılmıştır (tohum 42). Bu tek ayırma üzerinde yapılan bir değerlendirmedir.

TF-IDF karakter üçlüleri ve dörtlüleri en az iki eğitim belgesinde görülme şartıyla çıkarıldı. 119 eğitim örneğinden 1.347 özellik ve altı sınıf merkezi hesaplandı. Uygulamanın TypeScript puanlarıyla Python uygulamasının kosinüs benzerlikleri testte 0,00001 toleransla karşılaştırıldı.

| Konu | Test | Önceki kurallar | Salt model | Birleşik |
|---|---:|---:|---:|---:|
| Görüntü kaybı | 6 | 1 | 6 | 5 |
| Disk görünmüyor | 6 | 1 | 6 | 6 |
| Ekran kartı ısınması | 9 | 0 | 9 | 8 |
| İşlemci ısınması | 2 | 0 | 2 | 2 |
| Bellekle ilişkili çökme | 9 | 5 | 9 | 9 |
| Toplam doğru belirti eşleşmesi | 32 | 7 | 32 | 30 |
| Konu dışı soruya yanlış vaka önerisi | 10 | 0 | 4 | 0 |

Birleşik yöntem mevcut kurallara öncelik verir. Eşleşmeyen sorularda modelin en yüksek benzerliği en az 0,22, ikinci sınıfla farkı en az 0,055 olmalı ve ilgili belirti metinde bulunmalıdır. SATA ve MEMORY_MANAGEMENT kural çıktıları karşılaştırmada sırasıyla disk ve bellek gruplarına sayıldı. Ek kuralların ve öğrenilen modelin ayrı katkısını belirlemek için ek deney gerekir. Bu test yalnızca konu yönlendirmesini değerlendirir. Yanıtın teknik doğruluğu, kesin kök neden, önceden uyarı süresi veya gerçek donanım arıza oranı bu deneyden çıkarılamaz.
