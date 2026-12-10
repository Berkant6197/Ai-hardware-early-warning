"""Controlled fault-injection simulator for thesis evaluation and jury demos."""

import copy
import datetime
from typing import Any, Dict

VALID_SCENARIOS = (
    "none",
    "thermal_throttling",
    "vram_bottleneck",
    "ram_leak",
    "disk_io_degradation",
    "whea_storm",
)


def apply_simulation(
    snapshot: Dict[str, Any], scenario: str, step: int
) -> Dict[str, Any]:
    """Mutate a copy of the telemetry snapshot according to the selected fault scenario."""
    if scenario == "none":
        return snapshot

    data = copy.deepcopy(snapshot)
    data["simulated_scenario"] = scenario
    gpus = data.get("gpu") or []
    gpu = gpus[0] if gpus else None

    if scenario == "thermal_throttling" and gpu is not None:
        temp = min(94.0, round(68.0 + step * 4.5, 2))
        gpu["temperature_c"] = temp
        gpu["load_percent"] = 98.0
        gpu["fan_speed_percent"] = min(100.0, round(55.0 + step * 8.0, 2))
        gpu["power_draw_w"] = round(min(170.0, 145.0 + step * 4.0), 2)
        # Clock drops significantly once thermal limit (>=83C) is crossed
        gpu["clock_graphics_mhz"] = 1860.0 if temp < 83.0 else max(1180.0, round(1860.0 - (temp - 82.0) * 65.0, 1))

    elif scenario == "vram_bottleneck" and gpu is not None:
        total_mb = float(gpu.get("memory_total_mb") or 12288.0)
        vram_pct = min(99.2, round(72.0 + step * 5.2, 2))
        used_mb = round(total_mb * (vram_pct / 100.0), 2)
        gpu["vram_usage_percent"] = vram_pct
        gpu["memory_used_mb"] = used_mb
        gpu["memory_free_mb"] = round(max(0.0, total_mb - used_mb), 2)
        gpu["memory_util_percent"] = min(99.0, round(65.0 + step * 6.0, 2))

    elif scenario == "ram_leak":
        ram = data["ram"]
        total_gb = float(ram.get("total_gb") or 16.0)
        ram_pct = min(97.5, round(70.0 + step * 4.5, 2))
        used_gb = round(total_gb * (ram_pct / 100.0), 2)
        ram["usage_percent"] = ram_pct
        ram["used_gb"] = used_gb
        ram["free_gb"] = round(max(0.0, total_gb - used_gb), 2)
        ram["swap_percent"] = min(85.0, round(20.0 + step * 10.0, 2))

    elif scenario == "disk_io_degradation":
        io_stats = data["disk"]["io_stats"]
        io_stats["read_mb_s"] = round(380.0 + step * 45.0, 2)
        io_stats["write_mb_s"] = round(290.0 + step * 40.0, 2)
        io_stats["read_iops"] = round(14500.0 + step * 1800.0, 1)
        io_stats["write_iops"] = round(11200.0 + step * 1500.0, 1)

    elif scenario == "whea_storm":
        now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
        base_rec = 900000 + step * 10
        data["hardware_errors"].append(
            {
                "record_number": base_rec + 1,
                "event_id": 19,
                "source": "Microsoft-Windows-WHEA-Logger",
                "event_type": "Warning",
                "time": now_iso,
                "message": "Corrected hardware error: Processor Core Machine Check Exception (Simulated)",
            }
        )
        if step >= 1:
            data["hardware_errors"].append(
                {
                    "record_number": base_rec + 2,
                    "event_id": 18,
                    "source": "Microsoft-Windows-WHEA-Logger",
                    "event_type": "Error",
                    "time": now_iso,
                    "message": "Fatal hardware error: Cache Hierarchy / Bus Interconnect Error (Simulated)",
                }
            )

    return data
