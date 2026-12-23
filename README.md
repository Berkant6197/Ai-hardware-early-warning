# Bilgisayar Donanımları İçin Yapay Zeka Destekli Erken Uyarı ve Performans Asistanı

Pamukkale Üniversitesi Bilgisayar Mühendisliği Lisans Tezi Projesi (Berkant Arslan — Danışman: Prof. Dr. Tufan TURACI).

## Windows kurulum paketi

64 bit Windows 10/11 için `DonanimIzleyici-Kurulum.exe` dosyasını açın. Kurulum kullanıcı hesabına yapılır. Python, Node.js veya harici veritabanı kurulumu gerekmez. Başlat menüsünden **Donanım İzleyici** paneli açılır ve ölçümler arka planda devam eder. **Donanım İzleyici'yi durdur** kısayolu ölçümleri durdurur. Kurulumda Windows oturumu açıldığında ölçümlerin otomatik başlaması seçilebilir.

Paket, ölçümleri `%LOCALAPPDATA%\DonanimIzleyici` altında yeni bir SQLite veritabanına kaydeder. Kaldırma sırasında bu klasör korunur. Asistan yerel bilgi tabanını kullanır. Kurulu panel kendi Electron penceresinde açılır. LibreHardwareMonitor izleyiciyle birlikte başlar ve zaten açıksa çalışan örnek kullanılır. Sensör aracı loopback adresinde çalışacak şekilde ayarlanmıştır. Donanım gerektiriyorsa [PawnIO sürücüsünü](https://github.com/namazso/PawnIO.Setup/releases) ayrıca kurun.

Kurulu sürümde Gemini kullanmak için Windows kullanıcı ortam değişkenlerine `DONANIM_GEMINI_API_KEY` adını ve kendi anahtarınızı ekleyin. Oturumu kapatıp yeniden açın. Otomatik modda soru ve ilgili ölçüm özetleri Gemini'ye gönderilebilir. Anahtar yoksa veya bağlantı kurulamazsa yerel asistan çalışır. Anahtarınızı dağıtım dosyalarına eklemeyin.

Kurulum dosyasını yeniden derlemek için depo kökünde aşağıdaki komutları çalıştırın. Node.js ve backend geliştirme bağımlılıkları derleme makinesinde kurulu olmalıdır. Inno Setup derleyicisi PATH üzerinde veya `build/windows/inno` klasöründe bulunabilir. Farklı bir konum için son komuta `-Compiler <ISCC.exe yolu>` ekleyin.

```powershell
python -m venv build/windows/python
.\build\windows\python\Scripts\python.exe -m pip install pyinstaller==6.22.3 -r collector/requirements.txt
& .\installer\windows\build.ps1
```

Çıktılar `build/windows/release` klasörüne yazılır. Dağıtım, uygulamanın kaynak ağacındaki `.env`, ölçüm veritabanları veya geliştirme verilerini kopyalamaz.

## Proje Yapısı

- `collector/` — **Katman 1:** Python Edge Telemetri Servisi, ön işleme (Z-score, trend eğimi), yerel SQLite tampon ve kontrollü arıza simülatörü
- `backend/` — **Katman 2 & 3:** NestJS API, WebSocket canlı akışı, SQLite (`sql.js`) / PostgreSQL zaman serisi veritabanı, cihaz bazlı `1m/5m/1h/1w` özetleri, yük durumuna duyarlı anomali motoru ve RAG + SLCP + LLM Asistanı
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

Varsayılan `LLM_PROVIDER=auto` ayarı API anahtarı varsa Gemini'yi seçer. `backend/.env` dosyasına anahtarı ve model ayarını ekleyin.

```env
LLM_PROVIDER=auto
GEMINI_API_KEY=buraya_gemini_api_key
GEMINI_MODEL=gemini-3.5-flash-lite
# veya
OPENAI_API_KEY=buraya_openai_api_key
```

Gemini yalnızca sohbet sorusunun konusunu ve istenen ölçüm türünü seçer. Sorunun metni Google'a gider. Uygulama, donanım ölçümlerini ve olay kayıtlarını yerelde okuyarak sohbet yanıtını ve sağlık raporunu oluşturur. Gemini kullanılamadığında sohbet yerel asistanla devam eder.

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

## Yük durumu ve haftalık özet

CPU sıcaklığı için LibreHardwareMonitor ve onun PawnIO sürücüsü kullanılır. Yerel kurulum `backend/data/tools/LibreHardwareMonitor` klasöründedir. Veri sunucusu `127.0.0.1:8085` üzerinden çalışır. Toplayıcı CPU donanım kimliğini doğrular ve `Core (Tctl/Tdie)` veya `CPU Package` sensörünü öncelikli seçer. Seçilen sensör adı ve kimliği ham ölçümde tutulur. CPU sensörü bulunamazsa sıcaklık boş kalır.

### AMD Radeon GPU sensörleri

Windows'ta AMD Radeon sensörleri aynı LibreHardwareMonitor veri sunucusundan okunur. AMD ekran kartı sürücüsü kurulu olmalı ve kart LibreHardwareMonitor'de görünmelidir. Otomatik başlangıç, LibreHardwareMonitor'ü ve yerel veri sunucusunu açar. Elle kurulumda LibreHardwareMonitor'ün GPU izlemesini ve `127.0.0.1:8085` üzerindeki web sunucusunu etkinleştirin.

`python collector/main.py --once --dry-run` çıktısındaki `gpu` listesinde kartı ve kullanılabilir sensörleri görebilirsiniz. Çekirdek sıcaklığı, yük, VRAM, fan, güç ve saat hızları kartın ve sürücünün sunduğu ölçümlere göre doldurulur. Okunamayan değerler `null` kalır. Birden fazla ekran kartı varsa Kasa görünümünde kart seçilebilir. Fan ve termometre seçilen kartın değerlerini gösterir. Karma sistemlerde NVIDIA kartları önce listelenir ve uyarılar ilk kartı kullanır. Tüm kartların ölçümleri ham telemetride saklanır.

### Windows otomatik başlangıcı

Bu bilgisayarda `Tez Hardware Telemetry` zamanlanmış görevi kuruludur. Kullanıcı Windows oturumunu açtıktan 20 saniye sonra `scripts/start-background.ps1` yönetici yetkisiyle gizli çalışır. LibreHardwareMonitor, 3001 portundaki backend ve iki saniyelik veri toplayıcı başlatılır. Backend ve sensör aracı 15 saniyelik döngülerle denetlenir. Toplayıcı bir döngü içinde kapanırsa görev çıkış kodunu kaydeder ve ilk yeniden başlatmayı gecikmeden dener. Tekrarlayan kapanışlar sonraki döngüde yeniden değerlendirilir.

Veriler `backend/data/live-test/telemetry.sqlite`, başlangıç günlükleri `backend/data/autostart` içinde tutulur. Arka plandaki asistan sağlayıcısı `backend/.env` ayarlarını kullanır. Proje klasörünün yolu değişirse görev yeniden kaydedilmelidir. Otomatik başlatmayı kapatmak için Windows Görev Zamanlayıcı'da bu görevi devre dışı bırakın. Çalışan gözetim görevini de sonlandırın. Önceden başlatılmış uygulama süreçleri ayrıca kapatılabilir.

- `GET /api/telemetry/latest?host=PC` ve `telemetry:update` son ölçümle birlikte yük durumunu verir. Kısa aralıkta ani CPU, GPU veya disk değişimi geçiş olarak işaretlenir. Genel istatistiksel alarm için benzer yükte art arda üç sapma gerekir. Kritik sıcaklık ve yeni donanım olayları geçiş sırasında da değerlendirilir.
- Geç ulaşan ölçümler geçmişte saklanır. Son ölçüm, veritabanına yazılma sırasından bağımsız olarak ölçüm zamanına göre seçilir. 60 saniyeden eski veri `STALE`, hiç ölçüm yoksa sağlık durumu `NO_DATA` olur. Bu durumlarda güncel sağlık skoru boştur.
- `GET /api/telemetry/summaries?host=PC&window=1w` kaydedilmiş haftalık özetleri getirir. `POST /api/telemetry/summarize?host=PC&window=1w` haftalık özeti saatlik özetlerden ve kapsanmayan ham ölçümlerden oluşturur. `observedMinutes` ölçüm bulunan dakika aralıklarının sayısıdır.
- Haftalık geçmişi rapora katmak için `POST /api/assistant/report` isteğinde `{"host":"PC","period":"7d","provider":"rag-local"}` gönderin. Sohbet isteği de `period` alanını kabul eder. Güncel telemetri bulunmadığında haftalık geçmiş, güncel sağlık skorundan ayrı gösterilir.

Mevcut Windows kurulumunda proje kökündeki `Donanim Izleyici.cmd` dosyasına çift tıklayarak izleyiciyi bir uygulama penceresinde açabilirsiniz. Bu kısayol kurulu veya yerelde derlenmiş masaüstü panelini kullanır. İzleyiciyi ayrıca [yerel panelden](http://127.0.0.1:3001/) veya sistem tepsisinden açabilirsiniz. Panel güncel sıcaklıkları, kullanım grafiklerini, geçmiş özetleri, uyarıları ve sağlık asistanını gösterir. Pencereyi kapatmak arka plan ölçümünü durdurmaz. Uyarı ve kritik olaylar Windows bildirimlerine iletilir. Backend varsayılan olarak yerel makineye bağlıdır. Farklı bir ağ adresi gerekiyorsa `BIND_HOST` ayarlanabilir.

Arka plan temizliği ilk dakika çalıştığında ve saat başlarında yürütülür. Önce kullanılabilir ham kayıtlardan özetler oluşturulur. Ham ölçümler 24 saat, 1 ve 5 dakikalık özetler 7 gün, saatlik ve günlük özetler 365 gün, haftalık özetler 90 gün saklanır. Uyarı ve kritik olayların kaydı korunur. Her olayın iki dakika öncesi ve sonrası için bulunan ham ölçümler 90 güne kadar korunur. SQLite, boş sayfaları yeniden kullanır ve yeterince alan boşaldığında dosya sıkıştırılır.

Asistanda “Bir aydır ekran kartım ne halde?”, “Son iki ayda RAM kullanımım nasıl değişti?” veya “10.12.2026 ile 20.12.2026 arasında işlemcim kaç dereceydi?” diye sorabilirsin. Bir ay 30 gün, iki ay 60 gün olarak yorumlanır. “Geçen ay” takvim ayını belirtir. 14 gün ve üzerindeki sürelerde dönem ikiye bölünür. Her yarıda en az üç ölçüm günü varsa ortalamalar karşılaştırılır. Bu genel kullanım karşılaştırmasında yük değişebilir. Aynı güçte soğutma analizi ayrı bir ölçüttür.

## Testler

Backend klasöründe `npm test` geçici SQLite üzerinde API ve zamanlayıcı testlerini çalıştırır. Proje kökünde `python -m unittest discover -s collector` ile sensör gerektirmeyen toplayıcı testlerini çalıştırabilirsiniz.

Başlangıç zamanı bilinen süreçlerin ilk 5 dakikası RAM artışı değerlendirmesine girmez. Sonraki 5 dakikada hem toplam RAM hem de aynı sürecin bellek kullanımı artarsa izleyici 5 dakika daha artış arar. On dakikalık gözlem boyunca her dakikanın ortancası bir öncekinden en az 0,5 yüzde puan yüksek olmalıdır. İlk beş süreç listesinde yeterli gözlemi bulunmayan süreçler için bu çıkarım yapılamaz. Kritik RAM/Swap doluluğu ayrıca değerlendirilir.

İşlemci kullanımı en az 30 saniye boyunca %80 ve üzerinde kaldığında uyarı panelinde bir bilgi kaydı görünür. Kısa süreli istatistiksel sapmalar analiz için saklanır ve Geçmiş ekranından incelenebilir. Sıcaklık kuralları ve donanım olayları ayrı değerlendirilir.

Kaydedilmiş bir oyun oturumunu sınamak için backend'i derledikten sonra proje kökünde `node experiments/replay_live_session.cjs backend/data/live-test` çalıştırın. Klasörde `telemetry.sqlite` ve `game_started/game_stopped` işaretlerini içeren `events.jsonl` bulunmalıdır. Sonuç `replay-results.json` dosyasına yazılır. Geliştirmede kullanılan kayıttaki sonuçları yeni oturumlarla da doğrulayın.
