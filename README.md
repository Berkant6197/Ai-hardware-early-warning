# Bilgisayar Donanımları İçin Yapay Zeka Destekli Erken Uyarı ve Performans Asistanı

Pamukkale Üniversitesi Bilgisayar Mühendisliği Lisans Tezi Projesi (Berkant Arslan — Danışman: Prof. Dr. Tufan TURACI).

## Proje Yapısı

- `collector/` — **Katman 1:** Python Edge Telemetri Servisi, ön işleme (Z-score, trend eğimi), yerel SQLite tampon ve kontrollü arıza simülatörü
- `backend/` — **Katman 2 & 3:** NestJS API, WebSocket canlı akışı, SQLite (`sql.js`) / PostgreSQL zaman serisi veritabanı ve `1m/5m/1h` özetleme motoru
- `docker-compose.yml` — Opsiyonel PostgreSQL / TimescaleDB kurulumu
- `ROADMAP.md` — 6 haftalık detaylı tez yol haritası ve tez dokümanı inceleme notları

---

## Hızlı Başlangıç (Geliştirme Modu — Sıfır Kurulum)

Varsayılan yapılandırma `sql.js` (dosya tabanlı SQLite: `backend/data/telemetry.sqlite`) kullanır; harici veritabanı kurulumu gerekmez.

### 1. Backend'i Başlatma (Katman 2)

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

### 3. Opsiyonel: Docker ile TimescaleDB / PostgreSQL Kullanımı

```powershell
docker compose up -d
```

Ardından `backend/.env` içinde `DB_TYPE=postgres` yapıp PostgreSQL bilgilerini girin.
