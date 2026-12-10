import unittest

from edge_preprocessor import EdgePreprocessor


def sample(cpu=10, ram=40, temperature=55, gpu_load=10, vram=30, read=2, errors=None):
    return {
        "cpu": {"usage_percent": cpu},
        "ram": {"usage_percent": ram},
        "disk": {"io_stats": {"read_mb_s": read}},
        "gpu": [{
            "temperature_c": temperature,
            "load_percent": gpu_load,
            "vram_usage_percent": vram,
        }],
        "hardware_errors": errors or [],
    }


class EdgePreprocessorTest(unittest.TestCase):
    def test_load_changes_keep_statistics_without_edge_alarms(self):
        processor = EdgePreprocessor()
        for index in range(8):
            processor.process(sample(cpu=10 + index % 3))

        spike = processor.process(sample(cpu=95, ram=94, gpu_load=95, vram=95, read=600))
        self.assertGreater(spike["z_scores"]["cpu_usage"], 3.5)
        self.assertEqual(spike["severity"], "NORMAL")
        self.assertEqual(spike["flags"], [])

        drop = processor.process(sample(cpu=8, gpu_load=2))
        self.assertEqual(drop["severity"], "NORMAL")

    def test_critical_temperature_and_event_still_flag(self):
        processor = EdgePreprocessor()
        thermal = processor.process(sample(temperature=92))
        self.assertEqual(thermal["severity"], "CRITICAL")
        self.assertTrue(any(flag.startswith("CRITICAL_GPU_TEMP") for flag in thermal["flags"]))

        hardware_event = processor.process(sample(errors=[{"event_type": "Error", "event_id": 18}]))
        self.assertEqual(hardware_event["severity"], "CRITICAL")
        self.assertIn("HARDWARE_LOG_EVENTS(1)", hardware_event["flags"])
