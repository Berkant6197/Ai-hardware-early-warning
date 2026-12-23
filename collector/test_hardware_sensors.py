import unittest
from unittest.mock import Mock, patch

from sensors.hardware_sensors import (
    ExtendedSensorCollector,
    _AsusAtkAcpiReader,
    _WmiFanFallback,
    _decode_acer_gaming_rpm,
    _decode_asus_dsts_rpm,
    _decode_clevo_duty_percent,
    _decode_clevo_fan_rpm,
    _decode_lenovo_fan_rpm,
    _decode_msi_ec_rpm,
)


def sensor(name, identifier, value, kind="Temperature"):
    return {"Text": name, "SensorId": identifier, "Value": value, "Type": kind}


class CpuSensorTest(unittest.TestCase):
    def test_dimm_temperature_excludes_gpu_and_invalid_values(self):
        reader = ExtendedSensorCollector(enable_wmi_fallback=False)
        payload = {"Children": [
            sensor("DIMM 1", "/ec/0/temperature/4", "42,0 °C"),
            sensor("DRAM Temp", "/ec/0/temperature/5", "44 °C"),
            sensor("DRAM Temp", "/gpu-nvidia/0/temperature/3", "89 °C"),
            sensor("DIMM 2", "/ec/0/temperature/6", "255 °C"),
        ]}
        self.assertEqual(reader.collect_from_snapshot(payload)["ram_temp_c"], 44)
        self.assertIsNone(reader.collect_from_snapshot(None)["ram_temp_c"])

    def test_lenovo_secondary_provider_fills_missing_gpu(self):
        reader = _WmiFanFallback()
        reader._probed = True
        reader._has_lenovo = reader._has_lenovo_other = True
        client = Mock()
        primary = Mock()
        secondary = Mock()
        primary.Fan_GetCurrentFanSpeed.side_effect = [2450, None, None]
        secondary.GetFeatureValue.return_value = 2870
        client.LENOVO_FAN_METHOD.return_value = [primary]
        client.LENOVO_OTHER_METHOD.return_value = [secondary]
        with patch.object(reader, "_connect", return_value=client), patch.object(reader._asus_acpi, "collect_fans", return_value=[]):
            fans = reader.collect_vendor_fans()
        self.assertEqual([(f["name"], f["rpm"]) for f in fans], [("CPU Fan", 2450), ("GPU Fan", 2870)])
        secondary.GetFeatureValue.assert_called_once_with(0x04030002)

    def test_cpu_identity_priority_and_decimal_comma(self):
        payload = {"Children": [
            sensor("GPU Core", "/nvidiagpu/0/temperature/0", "80 °C"),
            sensor("CCD1 (Tdie)", "/amdcpu/0/temperature/3", "60,5 °C"),
            sensor("Core (Tctl/Tdie)", "/amdcpu/0/temperature/2", "50,3 °C"),
            sensor("Core (SVI2 TFN)", "/amdcpu/0/voltage/0", "1,356 V", "Voltage"),
            sensor("Package", "/amdcpu/0/power/0", "45,8 W", "Power"),
            sensor("Core #1", "/amdcpu/0/power/1", "5 W", "Power"),
            sensor("GPU Package", "/gpu-amd/0/power/0", "105 W", "Power"),
            sensor("CPU Fan", "/lpc/it8688e/0/fan/0", "2400 RPM", "Fan"),
            sensor("CPU Fan", "/lpc/it8688e/0/control/0", "42,5 %", "Control"),
        ]}
        with patch("sensors.hardware_sensors.requests.get", return_value=Mock(
            status_code=200, json=lambda: payload,
        )):
            result = ExtendedSensorCollector(enable_wmi_fallback=False).collect()
        self.assertEqual(result["cpu_temp_c"], 50.3)
        self.assertEqual(result["cpu_voltage_v"], 1.356)
        self.assertEqual(result["cpu_package_power_w"], 45.8)
        self.assertEqual(result["cpu_temp_sensor_id"], "/amdcpu/0/temperature/2")
        self.assertEqual(result["fan_rpms"], [{"name": "CPU Fan", "rpm": 2400.0, "sensor_id": "/lpc/it8688e/0/fan/0"}])
        self.assertEqual(result["fan_controls"], [{"name": "CPU Fan", "percent": 42.5, "sensor_id": "/lpc/it8688e/0/control/0"}])

    def test_gpu_only_does_not_supply_cpu_temperature(self):
        with patch("sensors.hardware_sensors.requests.get", return_value=Mock(
            status_code=200, json=lambda: sensor("CPU Package", "/nvidiagpu/0/temperature/0", "60 °C"),
        )):
            self.assertIsNone(ExtendedSensorCollector(enable_wmi_fallback=False).collect()["cpu_temp_c"])

    def test_decode_asus_dsts_rpm(self):
        self.assertEqual(_decode_asus_dsts_rpm(0x10018), 2400.0)
        self.assertEqual(_decode_asus_dsts_rpm((0x10000 | 3100,)), 3100.0)
        self.assertEqual(_decode_asus_dsts_rpm(0x10000), 0.0)
        self.assertIsNone(_decode_asus_dsts_rpm(0x00018))
        self.assertIsNone(_decode_asus_dsts_rpm(0x1FFFF))

    def test_decode_lenovo_and_acer_rpm(self):
        self.assertEqual(_decode_lenovo_fan_rpm((2800,)), 2800.0)
        self.assertEqual(_decode_lenovo_fan_rpm(0), 0.0)
        self.assertIsNone(_decode_lenovo_fan_rpm(0xFFFF))
        self.assertIsNone(_decode_lenovo_fan_rpm(-1))

        # Acer: byte 0 = status (0 = ok), bytes 1..2 = 16-bit RPM
        self.assertEqual(_decode_acer_gaming_rpm((3200 << 8) | 0x00), 3200.0)
        self.assertEqual(_decode_acer_gaming_rpm((0 << 8) | 0x00), 0.0)
        self.assertIsNone(_decode_acer_gaming_rpm((3200 << 8) | 0x01))
        self.assertIsNone(_decode_acer_gaming_rpm((0xFFFF << 8) | 0x00))

    def test_vendor_fans_supplement_partial_lhm_without_duplicates(self):
        payload = {"Children": [
            sensor("Core (Tctl/Tdie)", "/amdcpu/0/temperature/2", "55,0 °C"),
            sensor("CPU Fan", "/ec/0/fan/0", "2200 RPM", "Fan"),
        ]}
        collector = ExtendedSensorCollector(enable_wmi_fallback=True)
        with patch.object(
            collector._wmi,
            "collect_vendor_fans",
            return_value=[
                {"name": "CPU Fan", "rpm": 2100.0, "sensor_id": "/wmi/lenovo/fan/0"},
                {"name": "GPU Fan", "rpm": 2900.0, "sensor_id": "/wmi/lenovo/fan/1"},
            ],
        ):
            result = collector.collect_from_snapshot(payload)
        self.assertEqual(len(result["fan_rpms"]), 2)
        self.assertEqual(result["fan_rpms"][0]["rpm"], 2200.0)
        self.assertEqual(result["fan_rpms"][1]["name"], "GPU Fan")
        self.assertEqual(result["fan_rpms"][1]["rpm"], 2900.0)

    def test_asus_atk_acpi_reader_collects_cpu_and_gpu_fans(self):
        reader = _AsusAtkAcpiReader()
        responses = {
            0x00110013: 0x1001A,  # 26 * 100 = 2600 RPM
            0x00110014: 0x1001E,  # 30 * 100 = 3000 RPM
            0x00110031: 0x00000,  # not present
        }
        with (
            patch.object(reader, "_open_handle", return_value=123),
            patch.object(reader, "_query_dsts", side_effect=lambda _h, dev: responses[dev]),
            patch("sensors.hardware_sensors.ctypes.windll.kernel32.CloseHandle", return_value=1),
        ):
            fans = reader.collect_fans()
        self.assertEqual(fans, [
            {"name": "CPU Fan", "rpm": 2600.0, "sensor_id": "/acpi/asus/fan/cpu"},
            {"name": "GPU Fan", "rpm": 3000.0, "sensor_id": "/acpi/asus/fan/gpu"},
        ])

    def test_decode_msi_and_clevo_fans(self):
        # MSI: 480000 / 0x00A0 (160) = 3000.0 RPM
        self.assertEqual(_decode_msi_ec_rpm(0x00, 0xA0), 3000.0)
        self.assertEqual(_decode_msi_ec_rpm(0x00, 0x00), 0.0)
        self.assertIsNone(_decode_msi_ec_rpm(0xFF, 0xFF))

        # Clevo: byte 2 = duty 0..255
        self.assertEqual(_decode_clevo_duty_percent(0x00800000), 50.2)
        self.assertEqual(_decode_clevo_duty_percent(0x00000000), 0.0)
        self.assertEqual(_decode_clevo_duty_percent(0x00FF0000), 100.0)
        self.assertIsNone(_decode_clevo_duty_percent(0x00FFFFFF))

        # Clevo RPM tachometer: 2156220 / 718 = 3003.1 RPM
        self.assertEqual(_decode_clevo_fan_rpm(718), 3003.1)
        self.assertEqual(_decode_clevo_fan_rpm(0), 0.0)
        self.assertIsNone(_decode_clevo_fan_rpm(0xFFFF))
