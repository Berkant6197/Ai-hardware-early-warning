# Bilgisayar Donanımları İçin Yapay Zeka Destekli Erken Uyarı ve Performans Asistanı — 6 Haftalık Yol Haritası

**Öğrenci:** Berkant Arslan (21253078)  
**Danışman:** Prof. Dr. Tufan TURACI  
**Bölüm:** Pamukkale Üniversitesi — Bilgisayar Mühendisliği  
**Hedef Süre:** 6 Hafta (1 – 1.5 Ay)

---

## 1. Proje Özeti ve 4 Katmanlı Mimari

Tez dokümanında (`tez latex.docx`) tanımlanan sistem, reaktif (eşik değer tabanlı) donanım izleme yaklaşımlarını proaktif ve yorumlanabilir **kestirimci bakım (predictive maintenance)** mimarisine dönüştürmeyi amaçlar:

1. **Katman 1 — Python Edge Telemetri ve Ön İşleme Servisi (`collector/`):**
   - CPU, RAM, Disk I/O (okuma/yazma MB/s, IOPS), GPU (`nvidia-smi`: yük, VRAM, sıcaklık, fan RPM/%, güç tüketimi W, çekirdek/bellek saat hızları), opsiyonel sensörler (LibreHardwareMonitor / WMI) ve Windows Olay Günlükleri (`WHEA-Logger`, `Kernel-Power`, `Disk`, `ntfs`, `nvlddmkm`, `BugCheck`).
   - **Edge Ön İşleme:** Kayan pencere (rolling window) ortalaması, Z-score anomali saptama, lineer regresyon eğimi (°C/dk, %/dk) ve ağ kesintilerine karşı yerel SQLite tampon (`OfflineBuffer`).
   - **Kontrollü Arıza Simülatörü (`simulator.py`):** Tez deneyleri ve jüri demosu için `thermal_throttling`, `vram_bottleneck`, `ram_leak`, `disk_io_degradation` ve `whea_storm` senaryoları.

2. **Katman 2 — SQL Zaman Serisi Veritabanı ve Özetleme Katmanı (`backend/` & `docker-compose.yml`):**
   - Ham telemetri anlık görüntüleri (`telemetry_snapshots`), tekilleştirilmiş donanım hata logları (`hardware_error_events`) ve zaman penceresi özetleri (`telemetry_summaries`: `1m`, `5m`, `1h` için min/avg/max/p95/eğim).
   - LLM'e ham binlerce satır yerine sıkıştırılmış istatistiksel trend özetleri gönderilerek token maliyeti ve gecikme optimize edilir.
   - Geliştirme kolaylığı için sıfır kurulumlu `sql.js` (SQLite) varsayılan olarak, üretim/ölçekleme için `docker-compose.yml` ile PostgreSQL/TimescaleDB desteklenir.

3. **Katman 3 — NestJS Analiz Motoru, RAG ve LLM API Entegrasyonu (Hafta 3–4):**
   - Çok değişkenli anomali tespiti, deterministik + istatistiksel Sağlık Skoru (0–100) ve `scikit-learn` Isolation Forest kıyaslaması.
   - Donanım Bilgi Tabanı (RAG): WHEA hata kodları (18, 19, 20, 47 vb.), termal throttling eşikleri, VRAM/RAM sızıntı örüntüleri ve geçmiş olay kayıtları.
   - SLCP (Structured Log Context Prompting) + Gemini / OpenAI API ile doğal dilde "Sağlık ve Optimizasyon Raporları" ve etkileşimli asistan.

4. **Katman 4 — Modern Gerçek Zamanlı Dashboard (Hafta 5):**
   - React + Vite + TailwindCSS + Recharts ile Canlı Donanım Dijital İkizi (Digital Twin), WebSocket canlı grafikler, Sağlık Skoru göstergesi, WHEA/Anomali zaman çizelgesi, AI Rapor & Sohbet paneli ve jüri demosu için simülasyon kontrolleri.

---

## 2. Haftalık Uygulama Planı (6 Hafta)

| Hafta | Faz | Hedeflenen Çıktılar | Durum |
|---|---|---|---|
| **Hafta 1** | **Katman 1: Edge Telemetri** | Modüler Python servisi (`collector/`), `nvidia-smi` zengin GPU metrikleri, `RecordNumber` tabanlı WHEA/System log tekilleştirme, Edge Z-score/eğim ön işleme, yerel SQLite tampon ve 5 senaryolu Arıza Simülatörü | ✅ Sprint 1'de Tamamlandı |
| **Hafta 2** | **Katman 2: Backend & SQL Özetleme** | NestJS 11 + TypeORM backend (`POST /api/telemetry`, Socket.IO canlı yayın, Swagger `/api/docs`), SQLite (`sql.js`) + PostgreSQL/TimescaleDB `docker-compose.yml`, `1m/5m/1h` zaman serisi özetleme servisi ve Cron işi | ✅ Sprint 1'de Tamamlandı |
| **Hafta 3** | **Katman 3A: Anomali & Sağlık Skoru** | Çok değişkenli anomali motoru (sıcaklık-yük-güç-saat hızı korelasyonu, VRAM/RAM sızıntı trendi), 0–100 Sağlık Skoru algoritması, Python `scikit-learn` Isolation Forest ile kıyaslama scripti (`experiments/benchmark_anomaly_detection.py`) | ✅ Sprint 2'de Tamamlandı |
| **Hafta 4** | **Katman 3B: RAG + LLM Asistanı** | Küratörlü 16 maddelik donanım bilgi tabanı (`WHEA 18/19/47`, `nvlddmkm 13/14/153`, `Display 4101`, `Disk 7/11/51/52/153`, `Kernel-Power 41`, fan=0), SLCP prompt motoru, Gemini/OpenAI + `rag-local` entegrasyonu ve sade Türkçe "Sağlık ve Optimizasyon Raporu" + Sohbet API'si | ✅ Sprint 3'te Tamamlandı |
| **Hafta 5** | **Katman 4: Web Dashboard** | React + Vite + TailwindCSS + Recharts arayüzü: Canlı Donanım Dijital İkizi, gerçek zamanlı grafikler, olay/WHEA zaman çizelgesi, AI rapor oluşturucu & soru-cevap asistanı, jüri sunumu için simülasyon tetikleyici | ⏳ Sıradaki Adım |
| **Hafta 6** | **Deneyler & Tez Yazımı** | Kontrollü stres ve arıza enjeksiyonu deneyleri (Precision, Recall, F1, erken uyarı süresi, edge/API gecikmesi, SQL özetleme ile token tasarrufu); Tez Bölümleri 2–5 yazımı, diyagramlar/ekran görüntüleri ve savunma sunumu | ⏳ Planlandı |

---

## 3. Mevcut Tez Dosyasında (`tez latex.docx`) Tespit Edilen Eksikler ve Düzeltme Notları

`tez latex.docx` incelendiğinde mevcut yapının henüz **taslak (Bölüm 1 + Kaynaklar)** aşamasında olduğu görülmüştür. Teslim öncesi mutlaka ele alınması gereken noktalar:

### A. Eksik Bölümler (Yazılması Gerekenler)
- **Bölüm 2 — Yöntem ve Sistem Mimarisi:** 4 katmanlı mimari diyagramı, Edge ön işleme matematiksel formülleri (Z-score, kayan eğim), SQL zaman serisi özetleme şeması (ER diyagramı), SLCP ve RAG akışı.
- **Bölüm 3 — Uygulama ve Gerçekleştirim:** Python telemetri modülleri, Windows Event Log (`EventID & 0xFFFF`, `RecordNumber`) tasarımı, NestJS API uç noktaları ve WebSocket akışı, LLM prompt yapısı, Dashboard ekran görüntüleri.
- **Bölüm 4 — Deneysel Sonuçlar ve Değerlendirme:** Donanım test ortamı (AMD Ryzen 5 5600X, 16 GB RAM, NVIDIA RTX 3060 12 GB, Kingston NVMe SSD), 5 simülasyon senaryosu sonuçları, geleneksel statik eşik vs. Edge+Z-score+LLM karşılaştırma tabloları, SQL özetlemenin LLM token/gecikme tasarrufu.
- **Bölüm 5 — Sonuç ve Öneriler:** Hedeflere ulaşım özeti, kısıtlar (ör. WMI termal sensör erişim izinleri, LLM API gecikmesi/maliyeti) ve gelecek çalışmalar (yerel küçük LLM / Ollama desteği, Linux `lm-sensors` / `journald` desteği).
- **Tablo Listesi, Şekil Listesi, Semboller:** Şu an boş; yeni bölümler eklendikçe doldurulmalı.

### B. Kaynakça ve Atıf Tutarsızlıkları (Jüri Öncesi Düzeltilmeli)
1. **Konu dışı kaynak:** `He, K., Sun, J., & Tang, X. (2010). Single Image Haze Removal Using Dark Channel Prior` — Görüntü sis giderme makalesi donanım kestirimci bakım konusuyla doğrudan ilişkili değil; literatür boşluğu bölümünde klasik donanım eşik izleme veya AIOps kaynaklarıyla değiştirilmesi önerilir.
2. **Atıfsız kaynak:** `T.C. Sanayi ve Teknoloji Bakanlığı (2019). 2023 Sanayi ve Teknoloji Stratejisi` kaynakçada yer alıyor ancak metin içinde atıf yapılmamış (Giriş'te yerli/sürdürülebilir bilişim bağlamında atıf verilebilir veya çıkarılabilir).
3. **Metin–Kaynakça uyumsuzluğu:** Literatür 7. maddede `DSP Analytic ve oxmaint (2025)` yazıyor, ancak kaynakçada karşılık olarak `Smith, J., & Patel, R. (2025)` bulunuyor. İki taraf aynı yazar/kurum adına hizalanmalı.
4. **Eksik kaynakça girişleri:** Metinde geçen `Time-LLM (2024)` ve `IEEE (2024)` (Hardware-in-the-Loop RUL) atıflarının tam künyeleri Kaynaklar bölümüne eklenmeli (ör. Jin et al., 2024 — *Time-LLM: Time Series Forecasting by Reprogramming Large Language Models*, ICLR 2024).
