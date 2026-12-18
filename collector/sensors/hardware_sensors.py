"""Optional extended motherboard/CPU temperature, voltage, and fan RPM sensors."""

import re
from typing import Any, Dict, Iterator, Optional

import requests


def _parse_sensor_number(raw: str) -> Optional[float]:
    match = re.search(r"[-+]?\d+(?:[.,]\d+)?", raw or "")
    if not match:
        return None
    try:
        return round(float(match.group(0).replace(",", ".")), 3)
    except ValueError:
        return None


def iter_lhm_nodes(node: Any) -> Iterator[Dict[str, Any]]:
    if isinstance(node, dict):
        yield node
        children = node.get("Children")
        if isinstance(children, list):
            for child in children:
                yield from iter_lhm_nodes(child)


class ExtendedSensorCollector:
    """Reads CPU-identified LibreHardwareMonitor sensors."""

    def __init__(self, lhm_url: str = "http://127.0.0.1:8085/data.json") -> None:
        self._lhm_url = lhm_url

    def _read_lhm_sensor(
        self, node: Dict[str, Any], state: Dict[str, Any]
    ) -> None:
        text = str(node.get("Text") or "").lower()
        value_str = str(node.get("Value") or "")
        parsed = _parse_sensor_number(value_str)
        sensor_id = str(node.get("SensorId") or "")
        is_cpu = sensor_id.startswith(("/amdcpu/", "/intelcpu/"))

        if parsed is not None:
            if is_cpu and node.get("Type") == "Temperature" and "°c" in value_str.lower():
                priority = 0 if "tctl" in text or "package" in text else 1
                previous = state.get("_temp_priority", 99)
                if priority < previous or (priority == previous and parsed > (state["cpu_temp_c"] or 0)):
                    state["cpu_temp_c"] = parsed
                    state["cpu_temp_sensor_name"] = node.get("Text")
                    state["cpu_temp_sensor_id"] = sensor_id
                    state["_temp_priority"] = priority
            elif is_cpu and node.get("Type") == "Voltage" and "core" in text:
                priority = 0 if "svi" in text else 1
                if priority < state.get("_voltage_priority", 99):
                    state["cpu_voltage_v"] = parsed
                    state["_voltage_priority"] = priority
            elif "rpm" in value_str.lower():
                state["fan_rpms"].append({"name": node.get("Text", "Fan"), "rpm": parsed})

    def read_snapshot(self) -> Optional[Dict[str, Any]]:
        """Fetch the local sensor tree once for the current sample."""
        try:
            resp = requests.get(self._lhm_url, timeout=0.4)
            if resp.status_code != 200:
                return None
            payload = resp.json()
            return payload if isinstance(payload, dict) else None
        except (requests.RequestException, ValueError):
            return None

    def collect_from_snapshot(self, payload: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        state: Dict[str, Any] = {
            "source": "unavailable",
            "cpu_temp_c": None,
            "cpu_voltage_v": None,
            "fan_rpms": [],
        }
        if payload is not None:
            for node in iter_lhm_nodes(payload):
                self._read_lhm_sensor(node, state)
            state.pop("_temp_priority", None)
            state.pop("_voltage_priority", None)
            state["source"] = (
                "librehardwaremonitor_cpu_unavailable"
                if state["cpu_temp_c"] is None else "librehardwaremonitor"
            )
        return state

    def collect(self) -> Dict[str, Any]:
        """Return extended sensor readings when available, else graceful empty state."""
        return self.collect_from_snapshot(self.read_snapshot())
