"""Main entrypoint for Layer 1: Python Edge Telemetry & Pre-processing Service."""

import argparse
import json
import sys
import time
from datetime import datetime, timezone
from typing import Any, Dict

import psutil
import requests

from config import API_URL, REQUEST_TIMEOUT_SEC, SAMPLE_INTERVAL_SEC
from edge_preprocessor import EdgePreprocessor, OfflineBuffer
from sensors.cpu_ram import (
    get_cpu_telemetry,
    get_host_profile,
    get_ram_telemetry,
    get_top_processes,
)
from sensors.disk import DiskCollector
from sensors.event_logs import WindowsEventLogCollector
from sensors.gpu import get_gpu_telemetry
from sensors.hardware_sensors import ExtendedSensorCollector
from simulator import VALID_SCENARIOS, apply_simulation


def _configure_stdio() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")


def send_payload(api_url: str, payload: Dict[str, Any]) -> bool:
    """POST a telemetry snapshot to the NestJS backend."""
    try:
        resp = requests.post(api_url, json=payload, timeout=REQUEST_TIMEOUT_SEC)
        return 200 <= resp.status_code < 300
    except requests.RequestException:
        return False


def main() -> int:
    _configure_stdio()

    parser = argparse.ArgumentParser(
        description="Edge Telemetry Collector for Hardware Predictive Maintenance"
    )
    parser.add_argument("--api-url", default=API_URL, help="NestJS telemetry ingestion endpoint")
    parser.add_argument(
        "--interval",
        type=float,
        default=SAMPLE_INTERVAL_SEC,
        help="Sampling interval in seconds",
    )
    parser.add_argument("--once", action="store_true", help="Collect a single snapshot and exit")
    parser.add_argument("--count", type=int, default=0, help="Number of snapshots to collect (0 = infinite)")
    parser.add_argument("--dry-run", action="store_true", help="Print telemetry JSON instead of sending to API")
    parser.add_argument(
        "--simulate",
        choices=VALID_SCENARIOS,
        default="none",
        help="Inject a controlled fault scenario for testing/demos",
    )
    args = parser.parse_args()

    max_count = 1 if args.once else args.count

    # Prime psutil CPU counters so the very first reading is accurate rather than 0.0%.
    psutil.cpu_percent(interval=None, percpu=True)
    disk_collector = DiskCollector()
    disk_collector.collect()
    time.sleep(0.5)

    host_profile = get_host_profile()
    sensor_collector = ExtendedSensorCollector()
    event_collector = WindowsEventLogCollector(lookback_seconds=60)
    preprocessor = EdgePreprocessor()
    buffer = OfflineBuffer()

    step = 0
    try:
        while max_count == 0 or step < max_count:
            cycle_start = time.monotonic()
            lhm_snapshot = sensor_collector.read_snapshot()
            snapshot: Dict[str, Any] = {
                "timestamp": datetime.now(timezone.utc).astimezone().isoformat(),
                "host_profile": host_profile,
                "cpu": get_cpu_telemetry(),
                "ram": get_ram_telemetry(),
                "disk": disk_collector.collect(),
                "gpu": get_gpu_telemetry(lhm_snapshot),
                "sensors": sensor_collector.collect_from_snapshot(lhm_snapshot),
                "top_processes": get_top_processes(limit=5),
                "hardware_errors": event_collector.collect(),
            }

            if args.simulate != "none":
                snapshot = apply_simulation(snapshot, args.simulate, step)

            snapshot["edge_analysis"] = preprocessor.process(snapshot)

            if args.dry_run:
                print(json.dumps(snapshot, indent=2, ensure_ascii=False))
            else:
                if buffer.pending_count() > 0:
                    flushed = buffer.flush(lambda p: send_payload(args.api_url, p))
                    if flushed:
                        print(f"[BUFFER] Flushed {flushed} buffered snapshots")

                if send_payload(args.api_url, snapshot):
                    sev = snapshot["edge_analysis"]["severity"]
                    cpu = snapshot["cpu"]["usage_percent"]
                    ram = snapshot["ram"]["usage_percent"]
                    gpu_temp = snapshot["gpu"][0]["temperature_c"] if snapshot["gpu"] else None
                    print(
                        f"[OK #{step + 1}] severity={sev} cpu={cpu}% ram={ram}% gpu_temp={gpu_temp}C errors={len(snapshot['hardware_errors'])}"
                        f" disk={snapshot['disk'].get('collection_status', 'unknown')}"
                    )
                else:
                    buffer.enqueue(snapshot)
                    print(
                        f"[OFFLINE #{step + 1}] Backend unreachable, queued locally (pending={buffer.pending_count()})"
                    )

            step += 1
            if max_count == 0 or step < max_count:
                time.sleep(max(0.0, max(0.2, args.interval) - (time.monotonic() - cycle_start)))
    except KeyboardInterrupt:
        print("\nTelemetri toplayıcı durduruldu.")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
