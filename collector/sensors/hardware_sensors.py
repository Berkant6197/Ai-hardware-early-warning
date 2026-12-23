"""Optional extended motherboard/CPU temperature, voltage, and fan RPM sensors."""

import ctypes
from ctypes import wintypes
import re
import struct
import sys
from typing import Any, Dict, Iterator, List, Optional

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


def _unwrap_wmi_int(raw: Any) -> Optional[int]:
    if isinstance(raw, (tuple, list)):
        raw = raw[0] if raw else None
    if raw is None:
        return None
    try:
        return int(raw)
    except (TypeError, ValueError):
        return None


def _decode_asus_dsts_rpm(raw: Any) -> Optional[float]:
    """Decode read-only ASUS WMI DSTS fan status value into RPM."""
    value = _unwrap_wmi_int(raw)
    if value is None or value < 0:
        return None
    # Bit 16 (0x10000) signals device presence on ASUS ATK WMI BIOS.
    if not (value & 0x10000):
        return None
    speed = value & 0xFFFF
    if speed == 0xFFFF:
        return None
    # ASUS BIOS Spec 8.3 reports speed in 100-RPM steps (0..255); some models report direct RPM.
    if speed <= 255:
        return float(speed * 100)
    if speed <= 20000:
        return float(speed)
    return None


def _decode_lenovo_fan_rpm(raw: Any) -> Optional[float]:
    """Decode read-only Lenovo LENOVO_FAN_METHOD.Fan_GetCurrentFanSpeed return value."""
    value = _unwrap_wmi_int(raw)
    if value is None or value < 0 or value > 20000 or value == 0xFFFF:
        return None
    return float(value)


def _decode_acer_gaming_rpm(raw: Any) -> Optional[float]:
    """Decode read-only Acer AcerGamingFunction.GetGamingSysInfo 64-bit response."""
    value = _unwrap_wmi_int(raw)
    if value is None or value < 0:
        return None
    status = value & 0xFF
    if status != 0:
        return None
    rpm = (value >> 8) & 0xFFFF
    if rpm == 0xFFFF or rpm > 20000:
        return None
    return float(rpm)


def _decode_msi_ec_rpm(hi: int, lo: int) -> Optional[float]:
    """Decode MSI EC 16-bit big-endian tachometer value using 480000 / raw."""
    if not (0 <= hi <= 255 and 0 <= lo <= 255):
        return None
    raw = (hi << 8) | lo
    if raw == 0:
        return 0.0
    if raw == 0xFFFF:
        return None
    rpm = round(480000.0 / raw, 1)
    if 100.0 <= rpm <= 15000.0:
        return rpm
    return None


def _decode_clevo_duty_percent(raw: Any) -> Optional[float]:
    """Decode Clevo CLEVO_GET.GetTempFanDuty 32-bit response (byte 2 = duty 0..255)."""
    value = _unwrap_wmi_int(raw)
    if value is None or value < 0:
        return None
    duty = (value >> 16) & 0xFF
    if duty == 0xFF and (value & 0xFFFF) == 0xFFFF:
        return None
    return round((duty * 100.0) / 255.0, 1)


def _decode_clevo_fan_rpm(raw16: int) -> Optional[float]:
    """Decode Clevo 16-bit EC tachometer counter (2156220 / raw) into RPM."""
    if raw16 < 0 or raw16 >= 0xFFFF:
        return None
    if raw16 == 0:
        return 0.0
    rpm = round(2156220.0 / raw16, 1)
    if 100.0 <= rpm <= 15000.0:
        return rpm
    return None


class _AsusAtkAcpiReader:
    """Read-only ASUS \\\\.\\ATKACPI IOCTL reader (works without Administrator rights)."""

    _DEVICE_PATH = r"\\.\ATKACPI"
    _IOCTL_ATK_ACPI = 0x0022240C
    _METHOD_DSTS = 0x53545344
    _GENERIC_READ = 0x80000000
    _GENERIC_WRITE = 0x40000000
    _FILE_SHARE_READ = 0x00000001
    _FILE_SHARE_WRITE = 0x00000002
    _OPEN_EXISTING = 3
    _INVALID_HANDLE = wintypes.HANDLE(-1).value
    _FANS = (
        (0x00110013, "CPU Fan", "/acpi/asus/fan/cpu"),
        (0x00110014, "GPU Fan", "/acpi/asus/fan/gpu"),
        (0x00110031, "Mid Fan", "/acpi/asus/fan/mid"),
    )

    def __init__(self) -> None:
        self._probed = False
        self._available = False

    def _open_handle(self) -> Optional[int]:
        if sys.platform != "win32":
            return None
        kernel32 = ctypes.windll.kernel32
        kernel32.CreateFileW.restype = wintypes.HANDLE
        kernel32.CreateFileW.argtypes = [
            wintypes.LPCWSTR,
            wintypes.DWORD,
            wintypes.DWORD,
            wintypes.LPVOID,
            wintypes.DWORD,
            wintypes.DWORD,
            wintypes.HANDLE,
        ]
        share = self._FILE_SHARE_READ | self._FILE_SHARE_WRITE
        for access in (self._GENERIC_READ | self._GENERIC_WRITE, self._GENERIC_READ):
            handle = kernel32.CreateFileW(
                self._DEVICE_PATH, access, share, None, self._OPEN_EXISTING, 0, None
            )
            if handle and handle != self._INVALID_HANDLE:
                return int(handle)
        return None

    def _query_dsts(self, handle: int, device_id: int) -> Optional[int]:
        kernel32 = ctypes.windll.kernel32
        kernel32.DeviceIoControl.restype = wintypes.BOOL
        kernel32.DeviceIoControl.argtypes = [
            wintypes.HANDLE,
            wintypes.DWORD,
            wintypes.LPVOID,
            wintypes.DWORD,
            wintypes.LPVOID,
            wintypes.DWORD,
            ctypes.POINTER(wintypes.DWORD),
            wintypes.LPVOID,
        ]
        in_buf = ctypes.create_string_buffer(
            struct.pack("<IIII", self._METHOD_DSTS, 8, device_id, 0), 16
        )
        out_buf = ctypes.create_string_buffer(16)
        bytes_returned = wintypes.DWORD(0)
        ok = kernel32.DeviceIoControl(
            wintypes.HANDLE(handle),
            wintypes.DWORD(self._IOCTL_ATK_ACPI),
            in_buf,
            wintypes.DWORD(16),
            out_buf,
            wintypes.DWORD(16),
            ctypes.byref(bytes_returned),
            None,
        )
        if not ok or bytes_returned.value < 4:
            return None
        return struct.unpack_from("<I", out_buf.raw, 0)[0]

    def collect_fans(self) -> List[Dict[str, Any]]:
        if sys.platform != "win32":
            return []
        if self._probed and not self._available:
            return []
        handle = self._open_handle()
        if handle is None:
            self._probed = True
            self._available = False
            return []
        self._probed = True
        self._available = True
        fans: List[Dict[str, Any]] = []
        try:
            for dev_id, label, sensor_id in self._FANS:
                try:
                    raw = self._query_dsts(handle, dev_id)
                except Exception:
                    raw = None
                rpm = _decode_asus_dsts_rpm(raw)
                if rpm is not None:
                    fans.append({"name": label, "rpm": rpm, "sensor_id": sensor_id})
        finally:
            try:
                kernel32 = ctypes.windll.kernel32
                kernel32.CloseHandle.restype = wintypes.BOOL
                kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
                kernel32.CloseHandle(wintypes.HANDLE(handle))
            except Exception:
                pass
        return fans


class _WmiFanFallback:
    """Safe, read-only Windows WMI fallback for laptop/OEM fans and LHM WMI."""

    _ASUS_FANS = (
        (0x00110013, "CPU Fan", "/wmi/asus/fan/cpu"),
        (0x00110014, "GPU Fan", "/wmi/asus/fan/gpu"),
        (0x00110031, "Mid Fan", "/wmi/asus/fan/mid"),
    )
    _LENOVO_FANS = (
        (0, "CPU Fan", "/wmi/lenovo/fan/0"),
        (1, "GPU Fan", "/wmi/lenovo/fan/1"),
        (2, "System Fan", "/wmi/lenovo/fan/2"),
    )
    _LENOVO_OTHER_FANS = (
        (0x04030001, "CPU Fan", "/wmi/lenovo/other/fan/1"),
        (0x04030002, "GPU Fan", "/wmi/lenovo/other/fan/2"),
    )
    _MSI_FANS = (
        (0xC8, "CPU Fan", "/wmi/msi/fan/cpu"),
        (0xCA, "GPU Fan", "/wmi/msi/fan/gpu"),
    )
    _CLEVO_FANS = (
        (1, "CPU Fan", "/wmi/clevo/control/1"),
        (2, "GPU Fan", "/wmi/clevo/control/2"),
    )
    _ACER_FANS = (
        ((0x02, 0x04), "CPU Fan", "/wmi/acer/fan/cpu"),
        ((0x06, 0x08), "GPU Fan", "/wmi/acer/fan/gpu"),
    )

    def __init__(self) -> None:
        self._probed = False
        self._asus_acpi = _AsusAtkAcpiReader()
        self._lhm_namespace: Optional[str] = None
        self._has_asus = False
        self._has_lenovo = False
        self._has_lenovo_other = False
        self._has_msi_acpi = False
        self._has_clevo = False
        self._has_acer = False
        self._hp_sensor_class: Optional[str] = None
        self._has_dell = False

    def _connect(self, namespace: str) -> Any:
        import wmi

        return wmi.WMI(namespace=namespace)

    def _probe(self) -> None:
        if self._probed:
            return
        self._probed = True
        if sys.platform != "win32":
            return
        try:
            import pythoncom

            pythoncom.CoInitialize()
        except Exception:
            pass

        for ns in ("root\\LibreHardwareMonitor", "root\\OpenHardwareMonitor"):
            try:
                client = self._connect(ns)
                if client.Sensor():
                    self._lhm_namespace = ns
                    break
            except Exception:
                continue

        try:
            wmi_root = self._connect("root\\WMI")
            try:
                if wmi_root.AsusAtkWmi_WMNB():
                    self._has_asus = True
            except Exception:
                pass
            try:
                if wmi_root.LENOVO_FAN_METHOD():
                    self._has_lenovo = True
            except Exception:
                pass
            try:
                if wmi_root.LENOVO_OTHER_METHOD():
                    self._has_lenovo_other = True
            except Exception:
                pass
            try:
                if wmi_root.MSI_ACPI():
                    self._has_msi_acpi = True
            except Exception:
                pass
            try:
                if wmi_root.CLEVO_GET():
                    self._has_clevo = True
            except Exception:
                pass
            try:
                if wmi_root.AcerGamingFunction():
                    self._has_acer = True
            except Exception:
                pass
        except Exception:
            pass

        try:
            hp_client = self._connect("root\\HP\\InstrumentedBIOS")
            for cls_name in ("HP_BIOSNumericSensor", "HPBIOS_BIOSNumericSensor"):
                try:
                    if getattr(hp_client, cls_name)():
                        self._hp_sensor_class = cls_name
                        break
                except Exception:
                    continue
        except Exception:
            pass

        try:
            client = self._connect("root\\dcim\\sysman")
            if client.DCIM_NumericSensor():
                self._has_dell = True
        except Exception:
            pass

    def collect_lhm_wmi_nodes(self) -> List[Dict[str, Any]]:
        """Read LibreHardwareMonitor/OpenHardwareMonitor sensors via WMI if HTTP is off."""
        self._probe()
        if not self._lhm_namespace:
            return []
        nodes: List[Dict[str, Any]] = []
        try:
            client = self._connect(self._lhm_namespace)
            for sensor in client.Sensor():
                sensor_type = str(getattr(sensor, "SensorType", "") or "")
                if sensor_type not in ("Temperature", "Power", "Voltage", "Fan", "Control"):
                    continue
                val = getattr(sensor, "Value", None)
                if val is None:
                    continue
                unit = {
                    "Temperature": "°C",
                    "Power": "W",
                    "Voltage": "V",
                    "Fan": "RPM",
                    "Control": "%",
                }[sensor_type]
                nodes.append({
                    "Text": str(getattr(sensor, "Name", "") or "Sensor"),
                    "SensorId": str(getattr(sensor, "Identifier", "") or ""),
                    "Type": sensor_type,
                    "Value": f"{float(val):.3f} {unit}",
                })
        except Exception:
            return []
        return nodes

    def collect_vendor_fans(self) -> List[Dict[str, Any]]:
        """Read laptop/OEM fan RPMs from read-only ACPI/WMI providers."""
        self._probe()
        fans: List[Dict[str, Any]] = []

        # ASUS \\.\ATKACPI works without Administrator privileges on TUF/ROG/Zenbook.
        asus_acpi_fans = self._asus_acpi.collect_fans()
        if asus_acpi_fans:
            fans.extend(asus_acpi_fans)
        elif self._has_asus:
            try:
                client = self._connect("root\\WMI")
                instances = client.AsusAtkWmi_WMNB()
                if instances:
                    atk = instances[0]
                    for dev_id, label, sensor_id in self._ASUS_FANS:
                        try:
                            rpm = _decode_asus_dsts_rpm(atk.DSTS(dev_id))
                        except Exception:
                            rpm = None
                        if rpm is not None:
                            fans.append({"name": label, "rpm": rpm, "sensor_id": sensor_id})
            except Exception:
                pass

        if self._has_lenovo:
            try:
                client = self._connect("root\\WMI")
                instances = client.LENOVO_FAN_METHOD()
                if instances:
                    lenovo = instances[0]
                    for fan_id, label, sensor_id in self._LENOVO_FANS:
                        try:
                            rpm = _decode_lenovo_fan_rpm(lenovo.Fan_GetCurrentFanSpeed(fan_id))
                        except Exception:
                            rpm = None
                        if rpm is not None and (fan_id < 2 or rpm > 0):
                            fans.append({"name": label, "rpm": rpm, "sensor_id": sensor_id})
            except Exception:
                pass

        if self._has_lenovo_other and not {"CPU Fan", "GPU Fan"}.issubset(f["name"] for f in fans):
            try:
                client = self._connect("root\\WMI")
                instances = client.LENOVO_OTHER_METHOD()
                if instances:
                    other = instances[0]
                    for feature_id, label, sensor_id in self._LENOVO_OTHER_FANS:
                        if any(f["name"] == label for f in fans):
                            continue
                        try:
                            rpm = _decode_lenovo_fan_rpm(other.GetFeatureValue(feature_id))
                        except Exception:
                            rpm = None
                        if rpm is not None:
                            fans.append({"name": label, "rpm": rpm, "sensor_id": sensor_id})
            except Exception:
                pass

        if self._has_msi_acpi and not fans:
            try:
                client = self._connect("root\\WMI")
                instances = client.MSI_ACPI()
                if instances and hasattr(instances[0], "Get_Data"):
                    msi = instances[0]
                    for reg_addr, label, sensor_id in self._MSI_FANS:
                        try:
                            pkg = client.Package_32.new()
                            raw_bytes = [0] * 32
                            raw_bytes[0] = reg_addr
                            pkg.Bytes = raw_bytes
                            out = msi.Get_Data(pkg)
                            out_bytes = getattr(out[0] if isinstance(out, (tuple, list)) else out, "Bytes", None)
                            if out_bytes and len(out_bytes) >= 3:
                                rpm = _decode_msi_ec_rpm(int(out_bytes[1]), int(out_bytes[2]))
                            else:
                                rpm = None
                        except Exception:
                            rpm = None
                        if rpm is not None:
                            fans.append({"name": label, "rpm": rpm, "sensor_id": sensor_id})
            except Exception:
                pass

        if self._has_clevo and not fans:
            try:
                client = self._connect("root\\WMI")
                instances = client.CLEVO_GET()
                if instances:
                    clevo = instances[0]
                    getter = getattr(clevo, "GetFan12Info", None) or getattr(clevo, "Fan12Info", None)
                    if getter is not None:
                        val = _unwrap_wmi_int(getter())
                        if val is not None and val >= 0:
                            cpu_rpm = _decode_clevo_fan_rpm(val & 0xFFFF)
                            gpu_rpm = _decode_clevo_fan_rpm((val >> 16) & 0xFFFF)
                            if cpu_rpm is not None:
                                fans.append({"name": "CPU Fan", "rpm": cpu_rpm, "sensor_id": "/wmi/clevo/fan/1"})
                            if gpu_rpm is not None:
                                fans.append({"name": "GPU Fan", "rpm": gpu_rpm, "sensor_id": "/wmi/clevo/fan/2"})
            except Exception:
                pass

        if self._has_acer:
            try:
                client = self._connect("root\\WMI")
                instances = client.AcerGamingFunction()
                if instances:
                    acer = instances[0]
                    for indices, label, sensor_id in self._ACER_FANS:
                        best_rpm: Optional[float] = None
                        for idx in indices:
                            try:
                                rpm = _decode_acer_gaming_rpm(acer.GetGamingSysInfo(0x01 | (idx << 8)))
                            except Exception:
                                rpm = None
                            if rpm is not None and (best_rpm is None or rpm > best_rpm):
                                best_rpm = rpm
                        if best_rpm is not None:
                            fans.append({"name": label, "rpm": best_rpm, "sensor_id": sensor_id})
            except Exception:
                pass

        if self._hp_sensor_class:
            try:
                client = self._connect("root\\HP\\InstrumentedBIOS")
                for idx, sensor in enumerate(getattr(client, self._hp_sensor_class)()):
                    sensor_type = getattr(sensor, "SensorType", None)
                    name = str(
                        getattr(sensor, "Name", "")
                        or getattr(sensor, "Description", "")
                        or f"Fan #{idx + 1}"
                    ).strip()
                    if sensor_type != 5 and "fan" not in name.lower():
                        continue
                    reading = getattr(sensor, "CurrentReading", None)
                    if reading is None:
                        continue
                    rpm = float(reading)
                    if 0 <= rpm <= 20000:
                        fans.append({"name": name, "rpm": rpm, "sensor_id": f"/wmi/hp/fan/{idx}"})
            except Exception:
                pass

        if self._has_dell:
            try:
                client = self._connect("root\\dcim\\sysman")
                for idx, sensor in enumerate(client.DCIM_NumericSensor()):
                    if getattr(sensor, "SensorType", None) != 5:
                        continue
                    reading = getattr(sensor, "CurrentReading", None)
                    if reading is None:
                        continue
                    rpm = float(reading)
                    if 0 <= rpm <= 20000:
                        name = str(getattr(sensor, "ElementName", "") or f"Fan #{idx + 1}").strip()
                        fans.append({"name": name, "rpm": rpm, "sensor_id": f"/wmi/dell/fan/{idx}"})
            except Exception:
                pass

        return fans

    def collect_vendor_controls(self) -> List[Dict[str, Any]]:
        """Read laptop/OEM fan duty percentages from read-only WMI providers (e.g. Monster/Clevo)."""
        self._probe()
        controls: List[Dict[str, Any]] = []
        if self._has_clevo:
            try:
                client = self._connect("root\\WMI")
                instances = client.CLEVO_GET()
                if instances and hasattr(instances[0], "GetTempFanDuty"):
                    clevo = instances[0]
                    for fan_idx, label, sensor_id in self._CLEVO_FANS:
                        try:
                            pct = _decode_clevo_duty_percent(clevo.GetTempFanDuty(fan_idx))
                        except Exception:
                            pct = None
                        if pct is not None:
                            controls.append({"name": label, "percent": pct, "sensor_id": sensor_id})
            except Exception:
                pass
        return controls


class ExtendedSensorCollector:
    """Reads CPU-identified LibreHardwareMonitor sensors and WMI fan fallbacks."""

    def __init__(
        self,
        lhm_url: str = "http://127.0.0.1:8085/data.json",
        enable_wmi_fallback: bool = True,
    ) -> None:
        self._lhm_url = lhm_url
        self._wmi = _WmiFanFallback() if enable_wmi_fallback else None

    def _read_lhm_sensor(
        self, node: Dict[str, Any], state: Dict[str, Any]
    ) -> None:
        text = str(node.get("Text") or "").lower()
        value_str = str(node.get("Value") or "")
        parsed = _parse_sensor_number(value_str)
        sensor_id = str(node.get("SensorId") or "")
        sensor_type = str(node.get("Type") or "")
        is_cpu = sensor_id.startswith(("/amdcpu/", "/intelcpu/"))

        if parsed is not None:
            # DIMM/SPD only. GPU memory junction is a different sensor.
            if (sensor_type == "Temperature" and "°c" in value_str.lower()
                    and 1 <= parsed <= 125 and "gpu" not in sensor_id.lower()
                    and "gpu" not in text and "vram" not in text
                    and (sensor_id.lower().startswith(("/ram/", "/dimm/", "/spd/"))
                         or "dimm" in text or "dram temp" in text)):
                state["ram_temp_c"] = max(state.get("ram_temp_c") or 0, parsed)
            if is_cpu and sensor_type == "Temperature" and "°c" in value_str.lower():
                priority = 0 if "tctl" in text or "package" in text else 1
                previous = state.get("_temp_priority", 99)
                if priority < previous or (priority == previous and parsed > (state["cpu_temp_c"] or 0)):
                    state["cpu_temp_c"] = parsed
                    state["cpu_temp_sensor_name"] = node.get("Text")
                    state["cpu_temp_sensor_id"] = sensor_id
                    state["_temp_priority"] = priority
            elif (is_cpu and sensor_type == "Power" and text.strip() in ("package", "cpu package")
                  and value_str.strip().lower().endswith(" w") and 0 < parsed <= 1500):
                state["cpu_package_power_w"] = parsed
                state["cpu_power_sensor_id"] = sensor_id
            elif is_cpu and sensor_type == "Voltage" and "core" in text:
                priority = 0 if "svi" in text else 1
                if priority < state.get("_voltage_priority", 99):
                    state["cpu_voltage_v"] = parsed
                    state["_voltage_priority"] = priority
            elif (sensor_type == "Fan" or "rpm" in value_str.lower()) and parsed >= 0:
                entry: Dict[str, Any] = {"name": node.get("Text", "Fan"), "rpm": parsed}
                if sensor_id:
                    entry["sensor_id"] = sensor_id
                state["fan_rpms"].append(entry)
            elif sensor_type == "Control" and "%" in value_str and 0 <= parsed <= 100:
                entry = {"name": node.get("Text", "Fan"), "percent": parsed}
                if sensor_id:
                    entry["sensor_id"] = sensor_id
                state["fan_controls"].append(entry)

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
            "ram_temp_c": None,
            "cpu_voltage_v": None,
            "cpu_package_power_w": None,
            "fan_rpms": [],
            "fan_controls": [],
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
        elif self._wmi is not None:
            wmi_nodes = self._wmi.collect_lhm_wmi_nodes()
            if wmi_nodes:
                for node in wmi_nodes:
                    self._read_lhm_sensor(node, state)
                state.pop("_temp_priority", None)
                state.pop("_voltage_priority", None)
                state["source"] = (
                    "librehardwaremonitor_cpu_unavailable"
                    if state["cpu_temp_c"] is None else "librehardwaremonitor_wmi"
                )

        if self._wmi is not None:
            vendor_fans = self._wmi.collect_vendor_fans()
            if vendor_fans:
                existing = {str(f.get("name") or "").strip().lower() for f in state["fan_rpms"]}
                for fan in vendor_fans:
                    if str(fan.get("name") or "").strip().lower() not in existing:
                        state["fan_rpms"].append(fan)
                        existing.add(str(fan.get("name") or "").strip().lower())
            vendor_controls = self._wmi.collect_vendor_controls()
            if vendor_controls:
                existing_ctrl = {str(c.get("name") or "").strip().lower() for c in state["fan_controls"]}
                for ctrl in vendor_controls:
                    if str(ctrl.get("name") or "").strip().lower() not in existing_ctrl:
                        state["fan_controls"].append(ctrl)
                        existing_ctrl.add(str(ctrl.get("name") or "").strip().lower())

        return state

    def collect(self) -> Dict[str, Any]:
        """Return extended sensor readings when available, else graceful empty state."""
        return self.collect_from_snapshot(self.read_snapshot())
