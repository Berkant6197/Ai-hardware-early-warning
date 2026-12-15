import unittest
from types import SimpleNamespace
from unittest.mock import patch

from sensors.cpu_ram import get_cpu_telemetry


class CpuTelemetryTest(unittest.TestCase):
    def test_windows_collects_cpu_usage_without_calling_native_kernel_counters(self):
        with (
            patch("sensors.cpu_ram.sys.platform", "win32"),
            patch("sensors.cpu_ram.psutil.cpu_percent", return_value=[25.0, 75.0]),
            patch("sensors.cpu_ram.psutil.cpu_freq", return_value=SimpleNamespace(current=3600.0)),
            patch("sensors.cpu_ram.psutil.cpu_count", side_effect=[2, 1]),
            patch("sensors.cpu_ram.psutil.cpu_stats") as cpu_stats,
        ):
            result = get_cpu_telemetry()

        cpu_stats.assert_not_called()
        self.assertEqual(result["usage_percent"], 50.0)
        self.assertEqual(result["core_usage"], [25.0, 75.0])
        self.assertEqual(result["frequency_mhz"], 3600.0)
        self.assertIsNone(result["ctx_switches"])
        self.assertIsNone(result["interrupts"])
