"""Stateful disk partition, throughput (MB/s & IOPS), and WMI health collector."""

import time
from functools import lru_cache
from typing import Any, Dict, List, Optional, Tuple

import psutil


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

    def collect(self) -> Dict[str, Any]:
        """Collect partition capacities, live I/O rates, and physical drive status."""
        partitions: List[Dict[str, Any]] = []
        gb = 1024**3
        for part in psutil.disk_partitions(all=False):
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
        read_mb_s = 0.0
        write_mb_s = 0.0
        read_iops = 0.0
        write_iops = 0.0

        if io_counters:
            current = (
                io_counters.read_bytes,
                io_counters.write_bytes,
                io_counters.read_count,
                io_counters.write_count,
            )
            if self._prev_time is not None and self._prev_counters is not None:
                dt = max(now - self._prev_time, 1e-3)
                mb = 1024**2
                read_mb_s = round(max(0, current[0] - self._prev_counters[0]) / mb / dt, 3)
                write_mb_s = round(max(0, current[1] - self._prev_counters[1]) / mb / dt, 3)
                read_iops = round(max(0, current[2] - self._prev_counters[2]) / dt, 1)
                write_iops = round(max(0, current[3] - self._prev_counters[3]) / dt, 1)

            self._prev_time = now
            self._prev_counters = current

        return {
            "partitions": partitions,
            "physical_drives": _get_physical_disk_health(),
            "io_stats": {
                "read_bytes": io_counters.read_bytes if io_counters else 0,
                "write_bytes": io_counters.write_bytes if io_counters else 0,
                "read_mb_s": read_mb_s,
                "write_mb_s": write_mb_s,
                "read_iops": read_iops,
                "write_iops": write_iops,
            },
        }
