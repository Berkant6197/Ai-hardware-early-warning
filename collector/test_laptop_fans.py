"""Synthetic provider responses. No hardware or COM calls are made."""
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from sensors.gpu import get_gpu_telemetry
from sensors.hardware_sensors import ExtendedSensorCollector

VENDORS = ("HP", "Dell", "ASUS", "Lenovo", "Acer", "MSI", "Clevo")
STATES = (
    ("running", 2400, 4000), ("cpu-stopped", 0, 4000), ("gpu-stopped", 2400, 0),
    ("both-stopped", 0, 0), ("missing-cpu", None, 4000), ("missing-gpu", 2400, None),
    ("missing-both", None, None),
)


def fake_provider(reader, vendor, cpu, gpu):
    client = Mock()
    if vendor in ("HP", "Dell"):
        # Enumerate GPU first and include an unrelated temperature sensor.
        label = "Name" if vendor == "HP" else "ElementName"
        rows = [SimpleNamespace(SensorType=kind, CurrentReading=value, **{label: name})
                for kind, name, value in [(5, "GPU Fan", gpu), (2, "CPU Temp", 50), (5, "CPU Fan", cpu)]]
        if vendor == "HP":
            reader._hp_sensor_class = "HP_BIOSNumericSensor"
            client.HP_BIOSNumericSensor.return_value = rows
        else:
            reader._has_dell = True
            client.DCIM_NumericSensor.return_value = rows
    elif vendor == "ASUS":
        reader._has_asus = True
        def dsts(device):
            rpm = {0x00110013: cpu, 0x00110014: gpu}.get(device)
            return 0 if rpm is None else 0x10000 | (rpm // 100)
        client.AsusAtkWmi_WMNB.return_value = [SimpleNamespace(DSTS=dsts)]
    elif vendor == "Lenovo":
        reader._has_lenovo = True
        client.LENOVO_FAN_METHOD.return_value = [
            SimpleNamespace(Fan_GetCurrentFanSpeed={0: cpu, 1: gpu}.get)]
    elif vendor == "Acer":
        reader._has_acer = True
        def get_info(command):
            rpm = {0x0201: cpu, 0x0601: gpu}.get(command)
            return 1 if rpm is None else rpm << 8
        client.AcerGamingFunction.return_value = [SimpleNamespace(GetGamingSysInfo=get_info)]
    elif vendor == "MSI":
        reader._has_msi_acpi = True
        def get_data(package):
            rpm = {0xC8: cpu, 0xCA: gpu}[package.Bytes[0]]
            counter = 0xFFFF if rpm is None else 480000 // rpm if rpm else 0
            return SimpleNamespace(Bytes=[0, counter >> 8, counter & 0xff])
        client.MSI_ACPI.return_value = [SimpleNamespace(Get_Data=get_data)]
    elif vendor == "Clevo":
        reader._has_clevo = True
        def counter(rpm):
            return 0xffff if rpm is None else round(2156220 / rpm) if rpm else 0
        packed = counter(cpu) | (counter(gpu) << 16)
        client.CLEVO_GET.return_value = [SimpleNamespace(GetFan12Info=lambda: packed)]
    return client


def sample(vendor, cpu, gpu):
    collector = ExtendedSensorCollector(enable_wmi_fallback=True)
    reader = collector._wmi
    reader._probed = True
    client = fake_provider(reader, vendor, cpu, gpu)
    with patch.object(reader, "_connect", return_value=client), patch.object(reader._asus_acpi, "collect_fans", return_value=[]):
        sensors = collector.collect_from_snapshot({"Children": []})
    with patch("sensors.gpu._collect_via_nvidia_smi", return_value=[{"name": "NVIDIA Test GPU"}]):
        adapters = get_gpu_telemetry(None, sensors["fan_rpms"], sensors["fan_controls"])
    return {"sensors": sensors, "gpu": adapters}


def expected(vendor, rpm):
    # Integer Clevo tachometer counters 898 and 539 have limited precision.
    if vendor == "Clevo" and rpm:
        return {2400: 2401.1, 4000: 4000.4}[rpm]
    return rpm


class LaptopFanTests(unittest.TestCase):
    def test_vendor_fan_matrix(self):
        for vendor in VENDORS:
            for state, cpu, gpu in STATES:
                with self.subTest(vendor=vendor, state=state):
                    payload = sample(vendor, cpu, gpu)
                    readings = {fan["name"]: fan["rpm"] for fan in payload["sensors"]["fan_rpms"]}
                    self.assertEqual(readings, {name: expected(vendor, rpm) for name, rpm in
                                     [("CPU Fan", cpu), ("GPU Fan", gpu)] if rpm is not None})
                    self.assertEqual(payload["gpu"][0].get("fan_speed_rpm"), expected(vendor, gpu))
