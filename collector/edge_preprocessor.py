"""Edge pre-processing (sliding window Z-score, trend slopes) and SQLite offline buffer."""

import json
import sqlite3
import time
from collections import deque
from contextlib import closing
from pathlib import Path
from typing import Any, Callable, Deque, Dict, List, Optional, Tuple

import numpy as np

from config import BUFFER_DB_PATH, EDGE_WINDOW_SIZE, THRESHOLDS


def _linear_slope_per_min(points: Deque[Tuple[float, float]]) -> Optional[float]:
    if len(points) < 3:
        return None
    t0 = points[0][0]
    x = np.array([(p[0] - t0) / 60.0 for p in points], dtype=float)
    y = np.array([p[1] for p in points], dtype=float)
    if np.allclose(x, x[0]):
        return 0.0
    slope = float(np.polyfit(x, y, 1)[0])
    return round(slope, 3)


def _z_score(points: Deque[Tuple[float, float]], value: float) -> Optional[float]:
    if len(points) < 5:
        return None
    arr = np.array([p[1] for p in points], dtype=float)
    std = float(np.std(arr))
    if std < 1e-6:
        return 0.0
    mean = float(np.mean(arr))
    return round((value - mean) / std, 2)


class EdgePreprocessor:
    """Computes rolling statistics, Z-scores, slopes, and edge severity flags."""

    def __init__(self, window_size: int = EDGE_WINDOW_SIZE) -> None:
        self._windows: Dict[str, Deque[Tuple[float, float]]] = {
            key: deque(maxlen=window_size)
            for key in (
                "cpu_usage",
                "ram_usage",
                "gpu_temp",
                "gpu_load",
                "vram_usage",
                "disk_read_mb_s",
                "disk_write_mb_s",
            )
        }

    def process(self, snapshot: Dict[str, Any]) -> Dict[str, Any]:
        """Analyze a telemetry snapshot on the edge and return edge_analysis."""
        now = time.monotonic()
        flags: List[str] = []
        severity = "NORMAL"

        def escalate(level: str) -> None:
            nonlocal severity
            if level == "CRITICAL" or (level == "WARNING" and severity == "NORMAL"):
                severity = level

        cpu_pct = float(snapshot.get("cpu", {}).get("usage_percent") or 0.0)
        ram_pct = float(snapshot.get("ram", {}).get("usage_percent") or 0.0)
        io_stats = snapshot.get("disk", {}).get("io_stats", {})
        read_mbs = float(io_stats.get("read_mb_s") or 0.0)
        write_mbs = float(io_stats.get("write_mb_s") or 0.0)
        partitions = snapshot.get("disk", {}).get("partitions") or []
        disk_max_pct = max((float(p.get("usage_percent") or 0.0) for p in partitions), default=0.0)

        gpus = snapshot.get("gpu") or []
        primary_gpu = gpus[0] if gpus else {}
        gpu_temp = primary_gpu.get("temperature_c")
        gpu_load = primary_gpu.get("load_percent")
        vram_pct = primary_gpu.get("vram_usage_percent")

        metrics: Dict[str, Optional[float]] = {
            "cpu_usage": cpu_pct,
            "ram_usage": ram_pct,
            "gpu_temp": float(gpu_temp) if gpu_temp is not None else None,
            "gpu_load": float(gpu_load) if gpu_load is not None else None,
            "vram_usage": float(vram_pct) if vram_pct is not None else None,
            "disk_read_mb_s": read_mbs,
            "disk_write_mb_s": write_mbs,
        }

        z_scores: Dict[str, Optional[float]] = {}
        for key, val in metrics.items():
            if val is None:
                z_scores[key] = None
                continue
            z = _z_score(self._windows[key], val)
            z_scores[key] = z
            self._windows[key].append((now, val))

        # The backend confirms workload-sensitive signals using consecutive samples.
        threshold_rules = [
            ("DISK_CAPACITY", disk_max_pct, THRESHOLDS["disk_warn"], THRESHOLDS["disk_crit"]),
            ("GPU_TEMP", metrics["gpu_temp"], THRESHOLDS["gpu_temp_warn"], THRESHOLDS["gpu_temp_crit"]),
        ]
        for label, value, warn_lim, crit_lim in threshold_rules:
            if value is None:
                continue
            if value >= crit_lim:
                flags.append(f"CRITICAL_{label}({value})")
                escalate("CRITICAL")
            elif value >= warn_lim:
                flags.append(f"HIGH_{label}({value})")
                escalate("WARNING")

        gpu_temp_slope = _linear_slope_per_min(self._windows["gpu_temp"])
        ram_slope = _linear_slope_per_min(self._windows["ram_usage"])

        hw_errors = snapshot.get("hardware_errors") or []
        if hw_errors:
            has_fatal = any(e.get("event_type") == "Error" or e.get("event_id") in (18, 41) for e in hw_errors)
            flags.append(f"HARDWARE_LOG_EVENTS({len(hw_errors)})")
            escalate("CRITICAL" if has_fatal else "WARNING")

        return {
            "severity": severity,
            "flags": flags,
            "z_scores": z_scores,
            "trends": {
                "gpu_temp_slope_c_per_min": gpu_temp_slope,
                "ram_slope_pct_per_min": ram_slope,
            },
        }


class OfflineBuffer:
    """SQLite-backed spool queue so telemetry survives temporary backend outages."""

    def __init__(self, db_path: str = BUFFER_DB_PATH) -> None:
        self._db_path = db_path
        Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self._db_path)) as conn, conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS buffered_telemetry (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    created_at REAL NOT NULL,
                    payload_json TEXT NOT NULL
                )
                """
            )
            # A separate checkpoint backfills the expanded source list once on upgrade.
            # The server deduplicates by device, record number and event time.
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS windows_event_cursor_v2 (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    record_number INTEGER NOT NULL
                )
                """
            )

    def load_event_cursor(self) -> Optional[int]:
        with closing(sqlite3.connect(self._db_path)) as conn:
            row = conn.execute("SELECT record_number FROM windows_event_cursor_v2 WHERE id = 1").fetchone()
            return row[0] if row else None

    def save_event_cursor(self, record_number: int, payload: Optional[Dict[str, Any]] = None) -> None:
        """Save the checkpoint and any events it covers in one transaction."""
        with closing(sqlite3.connect(self._db_path)) as conn, conn:
            if payload is not None:
                self._enqueue(conn, payload)
            conn.execute(
                """
                INSERT INTO windows_event_cursor_v2 (id, record_number) VALUES (1, ?)
                ON CONFLICT(id) DO UPDATE SET record_number = excluded.record_number
                """,
                (record_number,),
            )

    @staticmethod
    def _enqueue(conn: sqlite3.Connection, payload: Dict[str, Any]) -> None:
        conn.execute(
            "INSERT INTO buffered_telemetry (created_at, payload_json) VALUES (?, ?)",
            (time.time(), json.dumps(payload)),
        )

    def enqueue(self, payload: Dict[str, Any]) -> None:
        """Persist a failed payload locally for later replay."""
        with closing(sqlite3.connect(self._db_path)) as conn, conn:
            self._enqueue(conn, payload)

    def pending_count(self) -> int:
        """Return number of buffered payloads waiting for delivery."""
        with closing(sqlite3.connect(self._db_path)) as conn:
            row = conn.execute("SELECT COUNT(*) FROM buffered_telemetry").fetchone()
            return int(row[0]) if row else 0

    def flush(self, send_fn: Callable[[Dict[str, Any]], bool], max_batch: int = 50) -> int:
        """Attempt to deliver buffered payloads in FIFO order; stop on first failure."""
        sent = 0
        with closing(sqlite3.connect(self._db_path)) as conn:
            rows = conn.execute(
                "SELECT id, payload_json FROM buffered_telemetry ORDER BY id ASC LIMIT ?",
                (max_batch,),
            ).fetchall()
            for row_id, payload_json in rows:
                payload = json.loads(payload_json)
                if not send_fn(payload):
                    break
                conn.execute("DELETE FROM buffered_telemetry WHERE id = ?", (row_id,))
                conn.commit()
                sent += 1
        return sent
