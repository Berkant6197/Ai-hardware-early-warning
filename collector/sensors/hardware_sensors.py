"""Optional extended motherboard/CPU temperature, voltage, and fan RPM sensors."""

import re
from typing import Any, Dict, List, Optional

import requests


def _parse_sensor_number(raw: str) -> Optional[float]:
    match = re.search(r"[-+]?\d+(?:[.,]\d+)?", raw or "")
    if not match:
        return None
    try:
        return round(float(match.group(0).replace(",", ".")), 2)
    except ValueError:
        return None


class ExtendedSensorCollector:
    """Queries LibreHardwareMonitor HTTP JSON if available, else WMI thermal zones."""

    def __init__(self, lhm_url: str = "http://localhost:8085/data.json") -> None:
        self._lhm_url = lhm_url
        self._wmi_disabled = False

    def _walk_lhm_node(
        self, node: Dict[str, Any], state: Dict[str, Any]
    ) -> None:
        text = (node.get("Text") or "").lower()
        value_str = node.get("Value") or ""
        parsed = _parse_sensor_number(value_str)

        if parsed is not None:
            if "cpu" in text and ("package" in text or "tctl" in text or "core" in text) and "°c" in value_str.lower():
                if state["cpu_temp_c"] is None:
                    state["cpu_temp_c"] = parsed
            elif ("vcore" in text or "cpu core" in text) and "v" in value_str.lower():
                if state["cpu_voltage_v"] is None:
                    state["cpu_voltage_v"] = parsed
            elif "rpm" in value_str.lower():
                state["fan_rpms"].append({"name": node.get("Text", "Fan"), "rpm": parsed})

        for child in node.get("Children") or []:
            self._walk_lhm_node(child, state)

    def _try_lhm(self) -> Optional[Dict[str, Any]]:
        try:
            resp = requests.get(self._lhm_url, timeout=0.4)
            if resp.status_code != 200:
                return None
            payload = resp.json()
            state: Dict[str, Any] = {
                "source": "librehardwaremonitor",
                "cpu_temp_c": None,
                "cpu_voltage_v": None,
                "fan_rpms": [],
            }
            self._walk_lhm_node(payload, state)
            return state
        except Exception:
            return None

    def _try_wmi_thermal(self) -> Optional[Dict[str, Any]]:
        if self._wmi_disabled:
            return None
        try:
            import wmi

            client = wmi.WMI(namespace=r"root\wmi")
            zones = client.MSAcpi_ThermalZoneTemperature()
            temps_c = [
                round((float(z.CurrentTemperature) / 10.0) - 273.15, 2)
                for z in zones
                if getattr(z, "CurrentTemperature", None) is not None
            ]
            if not temps_c:
                return None
            return {
                "source": "wmi",
                "cpu_temp_c": max(temps_c),
                "cpu_voltage_v": None,
                "fan_rpms": [],
            }
        except Exception:
            # Avoid repeated COM access-denied overhead on non-elevated Windows sessions.
            self._wmi_disabled = True
            return None

    def collect(self) -> Dict[str, Any]:
        """Return extended sensor readings when available, else graceful empty state."""
        lhm_data = self._try_lhm()
        if lhm_data is not None:
            return lhm_data

        wmi_data = self._try_wmi_thermal()
        if wmi_data is not None:
            return wmi_data

        return {
            "source": "unavailable",
            "cpu_temp_c": None,
            "cpu_voltage_v": None,
            "fan_rpms": [],
        }
