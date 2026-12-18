import unittest
from unittest.mock import patch

from sensors.gpu import get_gpu_telemetry


def radeon(adapter_id, readings):
    hardware_id = f"/gpu-amd/{adapter_id}"
    sensors = [
        {
            "Type": kind,
            "Text": name,
            "Value": value,
            "SensorId": f"{hardware_id}/{kind.lower()}/{index}",
        }
        for index, (kind, name, value) in enumerate(readings)
    ]
    return {
        "HardwareId": hardware_id,
        "Text": "AMD Radeon",
        "Children": [{"Text": "Sensors", "Children": sensors}],
    }


class GpuTelemetryTest(unittest.TestCase):
    @patch("sensors.gpu._collect_via_gputil", return_value=[])
    @patch("sensors.gpu._collect_via_nvidia_smi", return_value=None)
    def test_amd_only_maps_radeon_sensors_and_normalizes_memory(self, smi, gputil):
        snapshot = {"Children": [{"Children": [radeon(0, [
            ("Temperature", "GPU Core", "52,5 °C"),
            ("Temperature", "GPU Hot Spot", "71,0 °C"),
            ("Load", "GPU Core", "0,0 %"),
            ("Load", "GPU Memory", "15,0 %"),
            ("Control", "GPU Fan", "25,0 %"),
            ("Fan", "GPU Fan", "900 RPM"),
            ("Power", "GPU Package", "65,5 W"),
            ("Power", "GPU PPT", "100,0 W"),
            ("Clock", "GPU Core", "1150,0 MHz"),
            ("Clock", "GPU Memory", "2000,0 MHz"),
            ("Data", "GPU Memory Total", "8,0 GB"),
            ("SmallData", "GPU Memory Used", "2048,0 MB"),
        ])]}]}
        [gpu] = get_gpu_telemetry(snapshot)
        self.assertEqual(gpu, {
            "id": -1,
            "name": "AMD Radeon",
            "load_percent": 0,
            "temperature_c": 52.5,
            "fan_speed_percent": 25,
            "fan_speed_rpm": 900,
            "power_draw_w": 65.5,
            "power_limit_w": None,
            "clock_graphics_mhz": 1150,
            "clock_memory_mhz": 2000,
            "memory_util_percent": 15,
            "memory_total_mb": 8192,
            "memory_used_mb": 2048,
            "memory_free_mb": 6144,
            "vram_usage_percent": 25,
        })

    @patch("sensors.gpu._collect_via_nvidia_smi", return_value=[{"id": 0, "name": "NVIDIA"}])
    def test_mixed_system_keeps_nvidia_first_and_partial_readings_nullable(self, smi):
        snapshot = {"Children": [
            radeon(0, [
                ("Temperature", "GPU Hot Spot", "75 °C"),
                ("Fan", "GPU Fan", "1100 RPM"),
                ("Load", "GPU Core", "-"),
                ("Load", "D3D 3D", "14,0 %"),
                ("SmallData", "GPU Memory Total", "8192 MB"),
                ("SmallData", "D3D Dedicated Memory Total", "4096 MB"),
                ("SmallData", "D3D Dedicated Memory Used", "512 MB"),
            ]),
            radeon(1, [("Temperature", "GPU Core", "39 °C")]),
            {"HardwareId": "/amdcpu/0", "Text": "AMD CPU"},
            {"HardwareId": "/gpu-nvidia/0", "Text": "NVIDIA"},
        ]}
        nvidia, first_amd, second_amd = get_gpu_telemetry(snapshot)
        self.assertEqual(nvidia, {"id": 0, "name": "NVIDIA"})
        self.assertEqual(first_amd["id"], -1)
        self.assertIsNone(first_amd["temperature_c"])
        self.assertIsNone(first_amd["fan_speed_percent"])
        self.assertEqual(first_amd["fan_speed_rpm"], 1100)
        self.assertEqual(first_amd["load_percent"], 14)
        self.assertEqual(first_amd["vram_usage_percent"], 12.5)
        self.assertEqual(second_amd["id"], -2)
        self.assertEqual(second_amd["temperature_c"], 39)
        self.assertEqual(get_gpu_telemetry(), [nvidia])
