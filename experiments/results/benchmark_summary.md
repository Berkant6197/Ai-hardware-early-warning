# Katman 3A Deneysel Karşılaştırma Sonuçları (Benchmark Summary)

- **Veri Seti:** 600 örnek (20 dk @ 2 sn), 143 arıza/ön-belirti örneği, 5 farklı donanım arıza senaryosu

## 1. Anomali Tespit Başarımı (Precision / Recall / F1 / FPR)

| Yöntem | Precision | Recall | F1-Score | FPR | Ort. Erken Uyarı (sn) |
|---|---:|---:|---:|---:|---:|
| Static Threshold | 1.0000 | 0.4336 | 0.6049 | 0.0000 | 1.2 sn |
| Isolation Forest | 0.7500 | 0.4406 | 0.5551 | 0.0460 | 20.4 sn |
| Proposed Hybrid | 0.9795 | 1.0000 | 0.9896 | 0.0066 | 33.6 sn |

## 2. Senaryo Bazlı Erken Uyarı Süreleri (Kritik Eşikten Önce Kazanılan Süre)

| Senaryo | Static Threshold | Isolation Forest | Proposed Hybrid |
|---|---:|---:|---:|
| Thermal Throttling | 6.0 sn | 40.0 sn | 40.0 sn |
| VRAM Bottleneck | 0.0 sn | 32.0 sn | 34.0 sn |
| RAM Leak | 0.0 sn | 0.0 sn | 40.0 sn |
| Disk I/O Degradation | 0.0 sn | 30.0 sn | 30.0 sn |
| WHEA Storm | 0.0 sn | 0.0 sn | 24.0 sn |

## 3. SQL Zaman Serisi Özetleme Katmanının LLM Token Tasarrufu

- **30 Ham Örnek (1 dk):** 7251 bayt (~1813 token)
- **1 SQL Özet Kaydı (`1m`):** 173 bayt (~43 token)
- **Tasarruf Oranı:** **%97.61**
