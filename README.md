# Bilgisayar Donanımları İçin Yapay Zeka Destekli Erken Uyarı ve Performans Asistanı

Pamukkale Üniversitesi Bilgisayar Mühendisliği Lisans Tezi Projesi (Berkant Arslan — Danışman: Prof. Dr. Tufan TURACI).

## Proje Yapısı

- `collector/` — **Katman 1:** Python Edge Telemetri Servisi, ön işleme (Z-score, trend eğimi), yerel SQLite tampon ve kontrollü arıza simülatörü
- `backend/` — **Katman 2 & 3:** NestJS API, WebSocket canlı akışı, SQLite (`sql.js`) / PostgreSQL zaman serisi veritabanı, `1m/5m/1h` özetleme motoru, çok değişkenli anomali/sağlık skoru motoru ve RAG + SLCP + LLM Asistanı
- `experiments/` — **Değerlendirme:** Statik eşik vs. `scikit-learn` Isolation Forest vs. Önerilen Hibrit Motor karşılaştırma deneyleri
- `docker-compose.yml` — Opsiyonel PostgreSQL / TimescaleDB kurulumu
- `ROADMAP.md` — 6 haftalık detaylı tez yol haritası ve tez dokümanı inceleme notları

---

## Hızlı Başlangıç (Geliştirme Modu — Sıfır Kurulum)

Varsayılan yapılandırma `sql.js` (dosya tabanlı SQLite: `backend/data/telemetry.sqlite`) kullanır; harici veritabanı kurulumu gerekmez.

### 1. Backend'i Başlatma (Katman 2 & 3)

```powershell
cd backend
npm install
npm run build
npm run start:prod
```

- Sağlık kontrolü: `http://localhost:3000/api/health`
- Swagger API Dokümantasyonu: `http://localhost:3000/api/docs`

### 2. Telemetri Toplayıcıyı Çalıştırma (Katman 1)

```powershell
# Tek seferlik dry-run (terminalde JSON çıktısını görmek için)
python collector/main.py --once --dry-run

# Canlı veri akışı (2 saniyede bir backend'e gönderir)
python collector/main.py --interval 2

# Kontrollü arıza simülasyonu (tez deneyleri / jüri demosu)
python collector/main.py --count 10 --interval 1 --simulate thermal_throttling
python collector/main.py --count 5 --interval 1 --simulate whea_storm
```

Desteklenen `--simulate` senaryoları:
`none`, `thermal_throttling`, `vram_bottleneck`, `ram_leak`, `disk_io_degradation`, `whea_storm`.

### 3. Katman 3B — RAG & AI Sağlık Asistanı Kullanımı

Varsayılan `LLM_PROVIDER=auto` ayarıyla sistem API anahtarı olmadan da **RAG + SLCP tabanlı yerel Türkçe sentezleyici (`rag-local`)** ile çalışır. Gerçek Gemini veya OpenAI kullanmak için `backend/.env` dosyasına anahtarınızı eklemeniz yeterlidir:

```env
LLM_PROVIDER=auto
GEMINI_API_KEY=buraya_gemini_api_key
# veya
OPENAI_API_KEY=buraya_openai_api_key
```

Başlıca API uç noktaları:
- `POST /api/assistant/report` — SLCP + RAG bağlamı ile Sağlık ve Optimizasyon Raporu üretir ve kaydeder
- `GET /api/assistant/reports` — Kaydedilmiş raporları listeler
- `POST /api/assistant/chat` — Canlı donanım sağlığı hakkında doğal dilde soru-cevap (`{"question": "..."}`)
- `GET /api/assistant/knowledge-base` — 16 maddelik küratörlü donanım arıza bilgi tabanını sorgular

### 4. Opsiyonel: Docker ile TimescaleDB / PostgreSQL Kullanımı

```powershell
docker compose up -d
```

Ardından `backend/.env` içinde `DB_TYPE=postgres` yapıp PostgreSQL bilgilerini girin.
