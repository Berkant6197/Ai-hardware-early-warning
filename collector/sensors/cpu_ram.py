"""CPU, RAM, host profile, and top process telemetry collectors."""

import platform
import socket
import sys
from functools import lru_cache
from typing import Any, Dict, List

import psutil


@lru_cache(maxsize=1)
def get_host_profile() -> Dict[str, Any]:
    """Return static hardware and OS profile, cached once per process."""
    cpu_model = platform.processor() or "Unknown CPU"
    try:
        import wmi

        client = wmi.WMI()
        processors = client.Win32_Processor()
        if processors and processors[0].Name:
            cpu_model = processors[0].Name.strip()
    except Exception:
        pass

    mem = psutil.virtual_memory()
    return {
        "hostname": socket.gethostname(),
        "os": f"{platform.system()} {platform.release()}",
        "os_version": platform.version(),
        "architecture": platform.machine(),
        "cpu_model": cpu_model,
        "logical_cores": psutil.cpu_count(logical=True) or 0,
        "physical_cores": psutil.cpu_count(logical=False) or 0,
        "ram_total_gb": round(mem.total / (1024**3), 2),
    }


def get_cpu_telemetry() -> Dict[str, Any]:
    """Collect CPU utilization (single per-core call), frequency, and kernel stats."""
    per_core = psutil.cpu_percent(interval=None, percpu=True)
    overall = round(sum(per_core) / len(per_core), 2) if per_core else 0.0
    freq = psutil.cpu_freq()
    # The Windows native cpu_stats call can terminate the collector on access violation.
    # These optional counters are not used by the alert engine.
    stats = None if sys.platform == "win32" else psutil.cpu_stats()

    return {
        "usage_percent": overall,
        "core_usage": per_core,
        "frequency_mhz": round(freq.current, 1) if freq else None,
        "logical_cores": psutil.cpu_count(logical=True) or 0,
        "physical_cores": psutil.cpu_count(logical=False) or 0,
        "ctx_switches": stats.ctx_switches if stats is not None else None,
        "interrupts": stats.interrupts if stats is not None else None,
    }


def get_ram_telemetry() -> Dict[str, Any]:
    """Collect virtual memory and swap utilization metrics."""
    mem = psutil.virtual_memory()
    swap = psutil.swap_memory()
    gb = 1024**3

    return {
        "total_gb": round(mem.total / gb, 2),
        "used_gb": round(mem.used / gb, 2),
        "free_gb": round(mem.available / gb, 2),
        "usage_percent": round(mem.percent, 2),
        "swap_total_gb": round(swap.total / gb, 2),
        "swap_used_gb": round(swap.used / gb, 2),
        "swap_percent": round(swap.percent, 2),
    }


def get_top_processes(limit: int = 5) -> List[Dict[str, Any]]:
    """Return top processes sorted by memory footprint without raising on protected PIDs."""
    processes: List[tuple[psutil.Process, Dict[str, Any]]] = []
    for proc in psutil.process_iter(["pid", "name", "memory_percent", "cpu_percent", "create_time"]):
        try:
            info = proc.info
            started_at = info.get("create_time")
            processes.append(
                (proc, {
                    "pid": info["pid"],
                    "name": info["name"] or "unknown",
                    "started_at_ms": round(started_at * 1000) if started_at is not None else None,
                    "memory_percent": round(info.get("memory_percent") or 0.0, 2),
                    "cpu_percent": round(info.get("cpu_percent") or 0.0, 2),
                })
            )
        except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
            continue

    processes.sort(key=lambda item: (item[1]["memory_percent"], item[1]["cpu_percent"]), reverse=True)
    # Check selected process identities because psutil caches Process objects across samples.
    return [info for proc, info in processes[:limit] if proc.is_running()]
