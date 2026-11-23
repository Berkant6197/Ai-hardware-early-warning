"""GPU telemetry collector using nvidia-smi with GPUtil fallback."""

import csv
import io
import subprocess
from typing import Any, Dict, List, Optional

_NVIDIA_SMI_QUERY = (
    "index,name,utilization.gpu,utilization.memory,memory.total,"
    "memory.used,memory.free,temperature.gpu,fan.speed,power.draw,"
    "power.limit,clocks.gr,clocks.mem"
)


def _parse_float(value: str) -> Optional[float]:
    cleaned = value.strip()
    if not cleaned or cleaned.startswith("[") or cleaned.upper() in {"N/A", "NAN"}:
        return None
    try:
        return round(float(cleaned), 2)
    except ValueError:
        return None


def _parse_int(value: str) -> Optional[int]:
    parsed = _parse_float(value)
    return int(round(parsed)) if parsed is not None else None


def _collect_via_nvidia_smi() -> Optional[List[Dict[str, Any]]]:
    try:
        result = subprocess.run(
            [
                "nvidia-smi",
                f"--query-gpu={_NVIDIA_SMI_QUERY}",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=3,
            check=True,
        )
    except (FileNotFoundError, subprocess.SubprocessError):
        return None

    gpus: List[Dict[str, Any]] = []
    reader = csv.reader(io.StringIO(result.stdout.strip()))
    for row in reader:
        if len(row) < 13:
            continue
        mem_total = _parse_float(row[4])
        mem_used = _parse_float(row[5])
        vram_pct = (
            round((mem_used / mem_total) * 100.0, 2)
            if mem_total and mem_used is not None and mem_total > 0
            else None
        )
        gpus.append(
            {
                "id": _parse_int(row[0]) or 0,
                "name": row[1].strip(),
                "load_percent": _parse_float(row[2]),
                "memory_util_percent": _parse_float(row[3]),
                "memory_total_mb": mem_total,
                "memory_used_mb": mem_used,
                "memory_free_mb": _parse_float(row[6]),
                "vram_usage_percent": vram_pct,
                "temperature_c": _parse_float(row[7]),
                "fan_speed_percent": _parse_float(row[8]),
                "power_draw_w": _parse_float(row[9]),
                "power_limit_w": _parse_float(row[10]),
                "clock_graphics_mhz": _parse_float(row[11]),
                "clock_memory_mhz": _parse_float(row[12]),
            }
        )
    return gpus


def _collect_via_gputil() -> List[Dict[str, Any]]:
    try:
        import GPUtil

        gpus: List[Dict[str, Any]] = []
        for gpu in GPUtil.getGPUs():
            vram_pct = (
                round((gpu.memoryUsed / gpu.memoryTotal) * 100.0, 2)
                if gpu.memoryTotal
                else None
            )
            gpus.append(
                {
                    "id": gpu.id,
                    "name": gpu.name,
                    "load_percent": round(gpu.load * 100.0, 2),
                    "memory_util_percent": None,
                    "memory_total_mb": round(float(gpu.memoryTotal), 2),
                    "memory_used_mb": round(float(gpu.memoryUsed), 2),
                    "memory_free_mb": round(float(gpu.memoryFree), 2),
                    "vram_usage_percent": vram_pct,
                    "temperature_c": round(float(gpu.temperature), 2)
                    if gpu.temperature is not None
                    else None,
                    "fan_speed_percent": None,
                    "power_draw_w": None,
                    "power_limit_w": None,
                    "clock_graphics_mhz": None,
                    "clock_memory_mhz": None,
                }
            )
        return gpus
    except Exception:
        return []


def get_gpu_telemetry() -> List[Dict[str, Any]]:
    """Collect rich NVIDIA GPU telemetry using nvidia-smi, falling back to GPUtil."""
    gpus = _collect_via_nvidia_smi()
    if gpus is not None:
        return gpus
    return _collect_via_gputil()
