"""Collect NVIDIA and AMD GPU telemetry."""

import csv
import io
import math
import re
import subprocess
from typing import Any, Dict, List, Optional

from .hardware_sensors import iter_lhm_nodes

_NVIDIA_SMI_QUERY = (
    "index,name,utilization.gpu,utilization.memory,memory.total,"
    "memory.used,memory.free,temperature.gpu,fan.speed,power.draw,"
    "power.limit,clocks.gr,clocks.mem"
)

_AMD_HARDWARE_ID = re.compile(r"/(?:gpu-amd|atigpu)/(\d+)")
_LHM_VALUE = re.compile(r"([+-]?\d+(?:[.,]\d+)?)\s*(\S+)")
_MEMORY_UNIT_TO_MB = {
    "B": 1 / 1024**2,
    "KB": 1 / 1024,
    "MB": 1,
    "GB": 1024,
}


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
    except (OSError, subprocess.SubprocessError):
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


def _amd_gpu_readings(hardware: Dict[str, Any], hardware_id: str) -> Dict[str, Any]:
    readings = {}
    for sensor in iter_lhm_nodes(hardware):
        if not str(sensor.get("SensorId") or "").startswith(f"{hardware_id}/"):
            continue
        match = _LHM_VALUE.fullmatch(str(sensor.get("RawValue") or sensor.get("Value") or "").strip())
        if match:
            value = float(match[1].replace(",", "."))
            if math.isfinite(value):
                key = (sensor.get("Type"), str(sensor.get("Text") or "").strip().lower())
                readings[key] = (value, match[2])

    def read(kind: str, name: str, unit: str) -> Optional[float]:
        value, actual_unit = readings.get((kind, name), (None, None))
        return value if actual_unit == unit else None

    def memory(prefix: str) -> Dict[str, float]:
        result = {}
        for field in ("total", "used", "free"):
            name = f"{prefix} {field}"
            for kind in ("SmallData", "Data"):
                value, unit = readings.get((kind, name), (None, None))
                if unit in _MEMORY_UNIT_TO_MB and value >= 0:
                    result[field] = round(value * _MEMORY_UNIT_TO_MB[unit], 2)
                    break
        return result

    vram = memory("gpu memory")
    dedicated = memory("d3d dedicated memory")
    if not vram or (
        ("total" not in vram or "used" not in vram) and "total" in dedicated and "used" in dedicated
    ):
        vram = dedicated
    total, used, free = vram.get("total"), vram.get("used"), vram.get("free")
    vram_percent = None
    if total and used is not None and used <= total:
        vram_percent = round(used * 100 / total, 2)
        if free is None:
            free = round(total - used, 2)

    load = read("Load", "gpu core", "%")
    if load is None:
        load = read("Load", "d3d 3d", "%")

    return {
        "load_percent": load,
        "memory_util_percent": read("Load", "gpu memory", "%"),
        "memory_total_mb": total,
        "memory_used_mb": used,
        "memory_free_mb": free,
        "vram_usage_percent": vram_percent,
        "temperature_c": read("Temperature", "gpu core", "°C"),
        "fan_speed_percent": read("Control", "gpu fan", "%"),
        "fan_speed_rpm": read("Fan", "gpu fan", "RPM"),
        "power_draw_w": read("Power", "gpu package", "W"),
        "power_limit_w": None,
        "clock_graphics_mhz": read("Clock", "gpu core", "MHz"),
        "clock_memory_mhz": read("Clock", "gpu memory", "MHz"),
    }


def get_gpu_telemetry(lhm_snapshot: Optional[Dict[str, Any]] = None) -> List[Dict[str, Any]]:
    """Append AMD adapters from the LibreHardwareMonitor snapshot to the NVIDIA list."""
    nvidia = _collect_via_nvidia_smi()
    if nvidia is None:
        nvidia = _collect_via_gputil()

    amd = []
    for node in iter_lhm_nodes(lhm_snapshot):
        hardware_id = str(node.get("HardwareId") or "")
        adapter = _AMD_HARDWARE_ID.fullmatch(hardware_id)
        if adapter:
            amd.append({
                # NVIDIA uses nonnegative indices. Preserve those IDs on mixed systems.
                "id": -int(adapter[1]) - 1,
                "name": str(node.get("Text") or "AMD GPU").strip(),
                **_amd_gpu_readings(node, hardware_id),
            })
    return nvidia + amd
