"""Configuration constants and thresholds for the Edge Telemetry Collector."""

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent

API_URL = os.getenv("TELEMETRY_API_URL", "http://localhost:3000/api/telemetry")
SAMPLE_INTERVAL_SEC = float(os.getenv("SAMPLE_INTERVAL_SEC", "2.0"))
EDGE_WINDOW_SIZE = int(os.getenv("EDGE_WINDOW_SIZE", "30"))
REQUEST_TIMEOUT_SEC = float(os.getenv("REQUEST_TIMEOUT_SEC", "5.0"))
BUFFER_DB_PATH = str(BASE_DIR / "local_buffer.db")

# Edge warning and critical thresholds
THRESHOLDS = {
    "cpu_warn": 85.0,
    "cpu_crit": 95.0,
    "ram_warn": 85.0,
    "ram_crit": 95.0,
    "gpu_temp_warn": 80.0,
    "gpu_temp_crit": 88.0,
    "vram_warn": 85.0,
    "vram_crit": 95.0,
    "disk_warn": 85.0,
    "disk_crit": 95.0,
    "z_score_warn": 2.5,
    "z_score_crit": 3.5,
    "temp_slope_warn_c_per_min": 3.0,
    "ram_slope_warn_pct_per_min": 2.0,
}
