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
    @patch("sensors.gpu._collect_via_nvidia_smi")
    def test_laptop_controller_gpu_fan_is_used_only_for_one_discrete_card(self, smi):
        snapshot = {"Children": [
            radeon(0, []) | {"Text": "AMD Radeon(TM) Graphics"},
            {"Type": "Fan", "Text": "CPU Fan", "SensorId": "/ec/0/fan/0", "Value": "2400 RPM"},
            {"Type": "Fan", "Text": "GPU Fan", "SensorId": "/ec/0/fan/1", "Value": "1550 RPM"},
        ]}
        smi.return_value = [{"name": "NVIDIA GeForce RTX 3050 Ti Laptop GPU"}]
        gpu, integrated = get_gpu_telemetry(snapshot)
        self.assertEqual(gpu["fan_speed_rpm"], 1550)
        self.assertIsNone(integrated["fan_speed_rpm"])
        smi.return_value = [{"name": "NVIDIA A"}, {"name": "NVIDIA B"}]
        self.assertTrue(all(g.get("fan_speed_rpm") is None for g in get_gpu_telemetry(snapshot)))

    @patch("sensors.gpu._collect_via_nvidia_smi")
    def test_wmi_extra_gpu_fan_and_oem_ec_control_fallback(self, smi):
        smi.return_value = [{"name": "NVIDIA GeForce RTX 3050 Ti Laptop GPU"}]
        extra_fans = [
            {"name": "CPU Fan", "rpm": 2600.0, "sensor_id": "/wmi/asus/fan/cpu"},
            {"name": "GPU Fan", "rpm": 2900.0, "sensor_id": "/wmi/asus/fan/gpu"},
        ]
        [gpu] = get_gpu_telemetry(None, extra_fans)
        self.assertEqual(gpu["fan_speed_rpm"], 2900.0)

        snapshot = {"Children": [
            {"Type": "Control", "Text": "VGA Fan", "SensorId": "/asus/0/control/1", "Value": "55 %"},
        ]}
        [gpu_pct] = get_gpu_telemetry(snapshot)
        self.assertEqual(gpu_pct["fan_speed_percent"], 55.0)

        smi.return_value = [{"name": "NVIDIA GeForce RTX 3050 Ti Laptop GPU"}]
        extra_controls = [
            {"name": "CPU Fan", "percent": 40.0, "sensor_id": "/wmi/clevo/control/1"},
            {"name": "GPU Fan", "percent": 62.5, "sensor_id": "/wmi/clevo/control/2"},
        ]
        [gpu_clevo] = get_gpu_telemetry(None, None, extra_controls)
        self.assertEqual(gpu_clevo["fan_speed_percent"], 62.5)

    @patch("sensors.gpu._collect_via_nvidia_smi")
    def test_nvidia_fans_match_by_model_and_keep_zero_rpm(self, smi):
        smi.return_value = [
            {"id": 0, "name": "NVIDIA GeForce RTX 3050 Ti Laptop GPU", "fan_speed_percent": None},
            {"id": 1, "name": "NVIDIA GeForce RTX 3060", "fan_speed_percent": 30},
        ]
        snapshot = {"Children": [
            {"HardwareId": "/gpu-nvidia/0", "Text": "NVIDIA GeForce RTX 3060", "Children": [
                {"SensorId": "/gpu-nvidia/0/fan/1", "Type": "Fan", "Text": "GPU", "Value": "0 RPM"},
                {"SensorId": "/gpu-nvidia/0/control/1", "Type": "Control", "Text": "GPU Fan", "Value": "20 %"},
            ]},
            {"HardwareId": "/gpu-nvidia/1", "Text": "NVIDIA GeForce RTX 3050 Ti Laptop GPU", "Children": [
                {"SensorId": "/gpu-nvidia/1/fan/0", "Type": "Fan", "Text": "GPU Fan 1", "Value": "-"},
                {"SensorId": "/gpu-nvidia/1/fan/1", "Type": "Fan", "Text": "GPU Fan 2", "Value": "1500 RPM"},
                {"SensorId": "/gpu-nvidia/1/control/1", "Type": "Control", "Text": "GPU Fan 2", "Value": "25,5 %"},
                {"SensorId": "/lpc/0/fan/0", "Type": "Fan", "Text": "CPU Fan", "Value": "2200 RPM"},
            ]},
        ]}
        laptop, desktop = get_gpu_telemetry(snapshot)
        self.assertEqual((laptop["fan_speed_percent"], laptop["fan_speed_rpm"]), (25.5, 1500))
        self.assertEqual((desktop["fan_speed_percent"], desktop["fan_speed_rpm"]), (30, 0))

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
