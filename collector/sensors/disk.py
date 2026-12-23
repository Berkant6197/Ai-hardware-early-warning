"""Stateful disk partition, throughput (MB/s & IOPS), and WMI health collector."""

import time
import ctypes
import json
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from functools import lru_cache
from typing import Any, Dict, List, Optional, Tuple

import psutil


def _local_partitions():
    if os.name != "nt":
        return psutil.disk_partitions(all=False)
    # Avoid querying removable, optical and disconnected network drives.
    kernel = ctypes.windll.kernel32
    mask = kernel.GetLogicalDrives()
    result = []
    for index in range(26):
        if mask & (1 << index):
            mount = chr(65 + index) + ":\\"
            if kernel.GetDriveTypeW(ctypes.c_wchar_p(mount)) == 3:
                result.append(SimpleNamespace(device=mount, mountpoint=mount, opts="", fstype="local"))
    return result


@lru_cache(maxsize=1)
def _get_physical_disk_health() -> List[Dict[str, str]]:
    """Query physical disk health once via WMI Win32_DiskDrive."""
    drives: List[Dict[str, str]] = []
    try:
        import wmi

        client = wmi.WMI()
        for disk in client.Win32_DiskDrive():
            drives.append(
                {
                    "model": (disk.Model or "Unknown").strip(),
                    "status": (disk.Status or "Unknown").strip(),
                    "media_type": (disk.MediaType or "Unknown").strip(),
                }
            )
    except Exception:
        pass
    return drives


class DiskCollector:
    """Tracks disk I/O counters across samples to compute live MB/s and IOPS."""

    def __init__(self) -> None:
        self._prev_time: Optional[float] = None
        self._prev_counters: Optional[Tuple[int, int, int, int]] = None
        self._physical_drives = []
        self._next_health_read = 0.0

    def collect(self) -> Dict[str, Any]:
        now = time.monotonic()
        read_health = now >= self._next_health_read
        command = [sys.executable]
        if not getattr(sys, "frozen", False):
            command.append(str(Path(__file__).resolve()))
        command.append("--probe")
        if read_health:
            command.append("--health")
            self._next_health_read = now + 60.0
        try:
            result = subprocess.run(
                command, capture_output=True, text=True, encoding="utf-8",
                timeout=2.0, check=True,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            data = json.loads(result.stdout)
        except (subprocess.SubprocessError, OSError, ValueError):
            self._prev_time = None
            self._prev_counters = None
            return {"partitions": [], "physical_drives": [], "io_stats": {},
                    "collection_status": "unavailable"}

        if read_health:
            self._physical_drives = data["physical_drives"]
            self._next_health_read = now + 60.0
        data["physical_drives"] = self._physical_drives
        io = data["io_stats"]
        current = tuple(io[key] for key in ("read_bytes", "write_bytes", "read_count", "write_count"))
        sampled_at = data.pop("sampled_at")
        if self._prev_time is not None and self._prev_counters is not None:
            dt = max(sampled_at - self._prev_time, 1e-3)
            for index, key in enumerate(("read_mb_s", "write_mb_s", "read_iops", "write_iops")):
                divisor = 1024**2 if index < 2 else 1
                io[key] = round(max(0, current[index] - self._prev_counters[index]) / dt / divisor, 3)
        self._prev_time = sampled_at
        self._prev_counters = current
        return data

    def _collect_direct(self, read_health=False) -> Dict[str, Any]:
        """Collect partition capacities, live I/O rates, and physical drive status."""
        partitions: List[Dict[str, Any]] = []
        gb = 1024**3
        for part in _local_partitions():
            if "cdrom" in part.opts.lower() or not part.fstype:
                continue
            try:
                usage = psutil.disk_usage(part.mountpoint)
                partitions.append(
                    {
                        "device": part.device,
                        "mountpoint": part.mountpoint,
                        "fstype": part.fstype,
                        "total_gb": round(usage.total / gb, 2),
                        "used_gb": round(usage.used / gb, 2),
                        "free_gb": round(usage.free / gb, 2),
                        "usage_percent": round(usage.percent, 2),
                    }
                )
            except (PermissionError, OSError):
                continue

        now = time.monotonic()
        io_counters = psutil.disk_io_counters()
        return {
            "partitions": partitions,
            "physical_drives": _get_physical_disk_health() if read_health else [],
            "collection_status": "ok" if io_counters else "unavailable",
            "sampled_at": now,
            "io_stats": {
                "read_bytes": io_counters.read_bytes if io_counters else 0,
                "write_bytes": io_counters.write_bytes if io_counters else 0,
                "read_count": io_counters.read_count if io_counters else 0,
                "write_count": io_counters.write_count if io_counters else 0,
                "read_mb_s": 0.0,
                "write_mb_s": 0.0,
                "read_iops": 0.0,
                "write_iops": 0.0,
            },
        }


def print_probe(read_health: bool) -> None:
    print(json.dumps(DiskCollector()._collect_direct(read_health)))


if __name__ == "__main__" and "--probe" in sys.argv:
    print_probe("--health" in sys.argv)
