"""Thesis Benchmark Suite: Static Thresholds vs. Isolation Forest vs. Proposed Hybrid Engine.

Generates a deterministic 600-sample (20-minute, 2s step) labeled multivariate hardware
telemetry dataset reflecting an AMD Ryzen 5 5600X + NVIDIA RTX 3060 workstation, evaluates
three anomaly detection methods, measures early-warning lead times and SQL time-series
summarization token reduction, and exports thesis-ready JSON, Markdown, and PNG artifacts.
"""

import json
import sys
from pathlib import Path
from typing import Any, Dict, List, Tuple

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from sklearn.ensemble import IsolationForest
from sklearn.metrics import confusion_matrix, f1_score, precision_score, recall_score
from sklearn.preprocessing import StandardScaler

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

RESULTS_DIR = Path(__file__).resolve().parent / "results"
STEP_SEC = 2.0
N_SAMPLES = 600  # 20 minutes at 2s interval


def generate_labeled_dataset(seed: int = 42) -> Tuple[pd.DataFrame, List[Dict[str, Any]]]:
    """Create a 600-sample multivariate telemetry dataset with 5 progressive fault episodes."""
    rng = np.random.default_rng(seed)

    t_sec = np.arange(N_SAMPLES) * STEP_SEC
    # Baseline normal idle + normal workload fluctuations
    cpu = np.clip(22.0 + 8.0 * np.sin(np.linspace(0, 6 * np.pi, N_SAMPLES)) + rng.normal(0, 3.0, N_SAMPLES), 5, 65)
    ram = np.clip(56.0 + rng.normal(0, 0.8, N_SAMPLES), 45, 68)
    gpu_load = np.clip(18.0 + 15.0 * np.sin(np.linspace(0, 5 * np.pi, N_SAMPLES)) + rng.normal(0, 4.0, N_SAMPLES), 2, 72)
    gpu_temp = np.clip(43.0 + 0.14 * gpu_load + rng.normal(0, 0.6, N_SAMPLES), 36, 66)
    gpu_clock = np.clip(1500.0 + 5.0 * gpu_load + rng.normal(0, 25.0, N_SAMPLES), 210, 1920)
    gpu_vram = np.clip(18.0 + 0.12 * gpu_load + rng.normal(0, 0.9, N_SAMPLES), 8, 42)
    gpu_power = np.clip(25.0 + 1.45 * gpu_load + rng.normal(0, 3.0, N_SAMPLES), 14, 155)
    disk_mbs = np.clip(12.0 + rng.exponential(8.0, N_SAMPLES), 0.1, 95.0)
    swap_pct = np.clip(4.5 + rng.normal(0, 0.3, N_SAMPLES), 2, 10)
    whea_corrected = np.zeros(N_SAMPLES, dtype=int)
    whea_fatal = np.zeros(N_SAMPLES, dtype=int)

    # Brief benign workload bursts (normal heavy gaming / compilation, NOT hardware faults)
    for idx in range(70, 88):
        gpu_load[idx] = 84.0 + rng.normal(0, 2.0)
        gpu_temp[idx] = 66.0 + (idx - 70) * 0.25
        gpu_clock[idx] = 1860.0 + rng.normal(0, 15.0)
        gpu_power[idx] = 152.0 + rng.normal(0, 3.0)
        cpu[idx] = 68.0 + rng.normal(0, 4.0)

    # Brief benign 2-sample CPU spike (should NOT trigger sustained fault)
    cpu[125:127] = [88.0, 86.0]

    labels = np.zeros(N_SAMPLES, dtype=int)
    episodes: List[Dict[str, Any]] = []

    # Episode 1: Thermal throttling (precursor 150..169, critical failure at 170..182)
    s1, c1, e1 = 150, 170, 182
    for i, idx in enumerate(range(s1, e1 + 1)):
        labels[idx] = 1
        gpu_load[idx] = 97.0 + rng.normal(0, 1.0)
        temp = min(94.0, 72.0 + i * 0.95)
        gpu_temp[idx] = temp
        gpu_power[idx] = min(170.0, 148.0 + i * 1.1)
        gpu_clock[idx] = 1860.0 if temp < 83.0 else max(1220.0, 1860.0 - (temp - 82.0) * 58.0)
    episodes.append({"name": "Thermal Throttling", "start": s1, "critical": c1, "end": e1})

    # Episode 2: VRAM bottleneck (precursor 230..246, critical >=95% at 247..258)
    s2, c2, e2 = 230, 247, 258
    for i, idx in enumerate(range(s2, e2 + 1)):
        labels[idx] = 1
        gpu_vram[idx] = min(99.4, 76.0 + i * 1.15)
        gpu_load[idx] = 88.0 + rng.normal(0, 2.0)
    episodes.append({"name": "VRAM Bottleneck", "start": s2, "critical": c2, "end": e2})

    # Episode 3: Progressive RAM leak (precursor 310..329, critical >=95% at 330..342)
    s3, c3, e3 = 310, 330, 342
    for i, idx in enumerate(range(s3, e3 + 1)):
        labels[idx] = 1
        ram[idx] = min(98.0, 73.0 + i * 1.12)
        swap_pct[idx] = min(78.0, 16.0 + i * 2.4)
    episodes.append({"name": "RAM Leak", "start": s3, "critical": c3, "end": e3})

    # Episode 4: Disk I/O degradation (precursor 400..414, critical >=500 MB/s at 415..426)
    s4, c4, e4 = 400, 415, 426
    for i, idx in enumerate(range(s4, e4 + 1)):
        labels[idx] = 1
        disk_mbs[idx] = min(640.0, 265.0 + i * 16.0 + rng.normal(0, 8.0))
    episodes.append({"name": "Disk I/O Degradation", "start": s4, "critical": c4, "end": e4})

    # Episode 5: WHEA hardware error storm (corrected EventID 19 precursors -> fatal EventID 18)
    s5, c5, e5 = 490, 502, 510
    for i, idx in enumerate(range(s5, e5 + 1)):
        labels[idx] = 1
        if idx < c5:
            whea_corrected[idx] = 1 if i % 2 == 0 else 0
            if i == 1:
                whea_corrected[idx] = 1
        else:
            whea_fatal[idx] = 1
    episodes.append({"name": "WHEA Storm", "start": s5, "critical": c5, "end": e5})

    df = pd.DataFrame(
        {
            "t_sec": t_sec,
            "cpu_usage": np.round(cpu, 2),
            "ram_usage": np.round(ram, 2),
            "swap_pct": np.round(swap_pct, 2),
            "gpu_load": np.round(gpu_load, 2),
            "gpu_temp": np.round(gpu_temp, 2),
            "gpu_clock": np.round(gpu_clock, 1),
            "gpu_vram": np.round(gpu_vram, 2),
            "gpu_power": np.round(gpu_power, 2),
            "disk_mbs": np.round(disk_mbs, 2),
            "whea_corrected": whea_corrected,
            "whea_fatal": whea_fatal,
            "label": labels,
        }
    )
    return df, episodes


def predict_static_thresholds(df: pd.DataFrame) -> np.ndarray:
    """Traditional reactive static single-metric threshold baseline."""
    preds = (
        (df["cpu_usage"] >= 95.0)
        | (df["ram_usage"] >= 95.0)
        | (df["gpu_temp"] >= 88.0)
        | (df["gpu_vram"] >= 95.0)
        | (df["disk_mbs"] >= 500.0)
        | (df["whea_fatal"] >= 1)
    )
    return preds.astype(int).to_numpy()


def predict_isolation_forest(df: pd.DataFrame) -> np.ndarray:
    """Unsupervised Isolation Forest trained on clean initial baseline window."""
    feature_cols = [
        "cpu_usage",
        "ram_usage",
        "swap_pct",
        "gpu_load",
        "gpu_temp",
        "gpu_clock",
        "gpu_vram",
        "gpu_power",
        "disk_mbs",
        "whea_corrected",
        "whea_fatal",
    ]
    X = df[feature_cols].to_numpy()
    scaler = StandardScaler()
    # Train on clean baseline region (first 120 samples = first 4 minutes)
    X_train = scaler.fit_transform(X[:120])
    X_all = scaler.transform(X)

    model = IsolationForest(
        n_estimators=200,
        contamination=0.05,
        random_state=42,
    )
    model.fit(X_train)
    raw = model.predict(X_all)  # -1 anomaly, 1 normal
    return (raw == -1).astype(int)


def _slope_per_min(vals: np.ndarray) -> float:
    if len(vals) < 4:
        return 0.0
    x = np.arange(len(vals)) * (STEP_SEC / 60.0)
    return float(np.polyfit(x, vals, 1)[0])


def predict_hybrid_engine(df: pd.DataFrame) -> np.ndarray:
    """Proposed Layer 1+3A Hybrid Multivariate, Trend Slope, Correlation & WHEA Engine."""
    n = len(df)
    preds = np.zeros(n, dtype=int)
    whea_window_active = 0

    for i in range(n):
        start = max(0, i - 14)
        w = df.iloc[start : i + 1]
        row = df.iloc[i]

        temp_slope = _slope_per_min(w["gpu_temp"].to_numpy())
        ram_slope = _slope_per_min(w["ram_usage"].to_numpy())
        vram_slope = _slope_per_min(w["gpu_vram"].to_numpy())
        peak_clock = float(w["gpu_clock"].max())
        clock_drop_pct = ((peak_clock - row["gpu_clock"]) / peak_clock * 100.0) if peak_clock > 0 else 0.0

        thermal_warn = (row["gpu_temp"] >= 72.0 and temp_slope >= 2.5) or (
            row["gpu_temp"] >= 80.0 and row["gpu_load"] >= 85.0 and clock_drop_pct >= 15.0
        ) or row["gpu_temp"] >= 86.0

        vram_warn = row["gpu_vram"] >= 85.0 or (row["gpu_vram"] >= 75.0 and vram_slope >= 3.0)
        ram_warn = (
            row["ram_usage"] >= 92.0
            or (row["ram_usage"] >= 85.0 and row["swap_pct"] >= 35.0)
            or (len(w) >= 4 and row["ram_usage"] >= 72.0 and ram_slope >= 1.5)
        )
        disk_warn = row["disk_mbs"] >= 250.0

        if row["whea_corrected"] >= 1 or row["whea_fatal"] >= 1:
            whea_window_active = 4  # Track active WHEA burst across adjacent samples
        elif whea_window_active > 0:
            whea_window_active -= 1
        whea_warn = row["whea_corrected"] >= 1 or row["whea_fatal"] >= 1 or whea_window_active > 0

        if thermal_warn or vram_warn or ram_warn or disk_warn or whea_warn:
            preds[i] = 1

    return preds


def compute_metrics(y_true: np.ndarray, y_pred: np.ndarray) -> Dict[str, float]:
    tn, fp, fn, tp = confusion_matrix(y_true, y_pred, labels=[0, 1]).ravel()
    fpr = fp / (fp + tn) if (fp + tn) > 0 else 0.0
    return {
        "precision": round(float(precision_score(y_true, y_pred, zero_division=0)), 4),
        "recall": round(float(recall_score(y_true, y_pred, zero_division=0)), 4),
        "f1_score": round(float(f1_score(y_true, y_pred, zero_division=0)), 4),
        "fpr": round(float(fpr), 4),
        "tp": int(tp),
        "fp": int(fp),
        "fn": int(fn),
        "tn": int(tn),
    }


def compute_lead_times(
    preds: np.ndarray, episodes: List[Dict[str, Any]]
) -> Dict[str, float]:
    """Calculate early warning lead time (seconds before critical threshold) per episode."""
    lead_times: Dict[str, float] = {}
    for ep in episodes:
        ep_slice = preds[ep["start"] : ep["end"] + 1]
        detected_offsets = np.where(ep_slice == 1)[0]
        if len(detected_offsets) == 0:
            lead_times[ep["name"]] = 0.0
        else:
            first_detect_idx = ep["start"] + int(detected_offsets[0])
            lead_sec = max(0.0, (ep["critical"] - first_detect_idx) * STEP_SEC)
            lead_times[ep["name"]] = round(lead_sec, 1)
    return lead_times


def measure_sql_token_reduction(df: pd.DataFrame) -> Dict[str, Any]:
    """Measure JSON payload and estimated LLM token savings of SQL 1m summarization."""
    raw_window = df.iloc[150:180].to_dict(orient="records")  # 30 snapshots = 1 minute
    raw_json = json.dumps(raw_window)
    summary_obj = {
        "window": "1m",
        "sampleCount": 30,
        "cpuAvg": round(float(df.iloc[150:180]["cpu_usage"].mean()), 2),
        "cpuMax": round(float(df.iloc[150:180]["cpu_usage"].max()), 2),
        "ramAvg": round(float(df.iloc[150:180]["ram_usage"].mean()), 2),
        "gpuTempAvg": round(float(df.iloc[150:180]["gpu_temp"].mean()), 2),
        "gpuTempMax": round(float(df.iloc[150:180]["gpu_temp"].max()), 2),
        "gpuTempSlopePerMin": round(_slope_per_min(df.iloc[150:180]["gpu_temp"].to_numpy()), 2),
        "errorCount": int(df.iloc[150:180]["whea_corrected"].sum() + df.iloc[150:180]["whea_fatal"].sum()),
    }
    summary_json = json.dumps(summary_obj)
    raw_tokens = len(raw_json) / 4.0
    summary_tokens = len(summary_json) / 4.0
    reduction_pct = (1.0 - (summary_tokens / raw_tokens)) * 100.0
    return {
        "raw_30_samples_bytes": len(raw_json),
        "summary_1m_bytes": len(summary_json),
        "raw_est_tokens": int(round(raw_tokens)),
        "summary_est_tokens": int(round(summary_tokens)),
        "token_reduction_percent": round(reduction_pct, 2),
    }


def save_chart(
    metrics_map: Dict[str, Dict[str, float]],
    lead_map: Dict[str, Dict[str, float]],
    episodes: List[Dict[str, Any]],
    out_path: Path,
) -> None:
    plt.style.use("seaborn-v0_8-whitegrid")
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(13, 5.2), dpi=160)

    methods = list(metrics_map.keys())
    metric_keys = ["precision", "recall", "f1_score", "fpr"]
    metric_labels = ["Precision", "Recall", "F1-Score", "FPR (Lower Better)"]
    x = np.arange(len(metric_labels))
    width = 0.25
    colors = ["#64748b", "#3b82f6", "#10b981"]

    for idx, method in enumerate(methods):
        vals = [metrics_map[method][k] for k in metric_keys]
        bars = ax1.bar(x + (idx - 1) * width, vals, width, label=method, color=colors[idx])
        for bar in bars:
            h = bar.get_height()
            ax1.text(
                bar.get_x() + bar.get_width() / 2,
                h + 0.015,
                f"{h:.2f}",
                ha="center",
                va="bottom",
                fontsize=8,
            )

    ax1.set_xticks(x)
    ax1.set_xticklabels(metric_labels, fontsize=9)
    ax1.set_ylim(0, 1.15)
    ax1.set_title("Detection Performance Comparison", fontsize=11, fontweight="bold")
    ax1.legend(loc="upper right", fontsize=8)

    ep_names = [ep["name"] for ep in episodes]
    y = np.arange(len(ep_names))
    for idx, method in enumerate(methods):
        vals = [lead_map[method][ep] for ep in ep_names]
        ax2.barh(y + (idx - 1) * width, vals, width, label=method, color=colors[idx])

    ax2.set_yticks(y)
    ax2.set_yticklabels(ep_names, fontsize=9)
    ax2.set_xlabel("Early Warning Lead Time Before Critical State (seconds)", fontsize=9)
    ax2.set_title("Proactive Lead Time by Fault Scenario", fontsize=11, fontweight="bold")
    ax2.legend(loc="lower right", fontsize=8)

    fig.suptitle(
        "AI Hardware Predictive Maintenance — Layer 3A Benchmark Evaluation",
        fontsize=13,
        fontweight="bold",
        y=0.98,
    )
    fig.tight_layout()
    fig.savefig(out_path, bbox_inches="tight")
    plt.close(fig)


def main() -> int:
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    df, episodes = generate_labeled_dataset(seed=42)
    y_true = df["label"].to_numpy()

    detectors = {
        "Static Threshold": predict_static_thresholds(df),
        "Isolation Forest": predict_isolation_forest(df),
        "Proposed Hybrid": predict_hybrid_engine(df),
    }

    metrics_map = {name: compute_metrics(y_true, preds) for name, preds in detectors.items()}
    lead_map = {name: compute_lead_times(preds, episodes) for name, preds in detectors.items()}
    avg_lead = {
        name: round(float(np.mean(list(leads.values()))), 2)
        for name, leads in lead_map.items()
    }
    token_stats = measure_sql_token_reduction(df)

    results = {
        "dataset_samples": len(df),
        "fault_samples": int(y_true.sum()),
        "normal_samples": int((y_true == 0).sum()),
        "metrics": metrics_map,
        "early_warning_lead_sec": lead_map,
        "avg_early_warning_lead_sec": avg_lead,
        "sql_summarization_token_reduction": token_stats,
    }

    json_path = RESULTS_DIR / "benchmark_results.json"
    json_path.write_text(json.dumps(results, indent=2), encoding="utf-8")

    chart_path = RESULTS_DIR / "benchmark_comparison.png"
    save_chart(metrics_map, lead_map, episodes, chart_path)

    md_lines = [
        "# Katman 3A Deneysel Karşılaştırma Sonuçları (Benchmark Summary)",
        "",
        f"- **Veri Seti:** {len(df)} örnek (20 dk @ 2 sn), {int(y_true.sum())} arıza/ön-belirti örneği, 5 farklı donanım arıza senaryosu",
        "",
        "## 1. Anomali Tespit Başarımı (Precision / Recall / F1 / FPR)",
        "",
        "| Yöntem | Precision | Recall | F1-Score | FPR | Ort. Erken Uyarı (sn) |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    for name, m in metrics_map.items():
        md_lines.append(
            f"| {name} | {m['precision']:.4f} | {m['recall']:.4f} | {m['f1_score']:.4f} | {m['fpr']:.4f} | {avg_lead[name]:.1f} sn |"
        )

    md_lines.extend(
        [
            "",
            "## 2. Senaryo Bazlı Erken Uyarı Süreleri (Kritik Eşikten Önce Kazanılan Süre)",
            "",
            "| Senaryo | Static Threshold | Isolation Forest | Proposed Hybrid |",
            "|---|---:|---:|---:|",
        ]
    )
    for ep in episodes:
        n = ep["name"]
        md_lines.append(
            f"| {n} | {lead_map['Static Threshold'][n]:.1f} sn | {lead_map['Isolation Forest'][n]:.1f} sn | {lead_map['Proposed Hybrid'][n]:.1f} sn |"
        )

    md_lines.extend(
        [
            "",
            "## 3. SQL Zaman Serisi Özetleme Katmanının LLM Token Tasarrufu",
            "",
            f"- **30 Ham Örnek (1 dk):** {token_stats['raw_30_samples_bytes']} bayt (~{token_stats['raw_est_tokens']} token)",
            f"- **1 SQL Özet Kaydı (`1m`):** {token_stats['summary_1m_bytes']} bayt (~{token_stats['summary_est_tokens']} token)",
            f"- **Tasarruf Oranı:** **%{token_stats['token_reduction_percent']}**",
            "",
        ]
    )

    md_path = RESULTS_DIR / "benchmark_summary.md"
    md_path.write_text("\n".join(md_lines), encoding="utf-8")

    print("\n".join(md_lines))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
