import json
import subprocess
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from sensors.disk import DiskCollector


def response(timestamp, count):
    return SimpleNamespace(stdout=json.dumps({
        "partitions": [], "physical_drives": [], "sampled_at": timestamp,
        "collection_status": "ok",
        "io_stats": dict(read_bytes=count, write_bytes=count, read_count=count,
                         write_count=count, read_mb_s=0, write_mb_s=0, read_iops=0, write_iops=0),
    }))


class DiskTest(unittest.TestCase):
    def test_timeout_recovers_without_reusing_previous_counters(self):
        with patch("sensors.disk.subprocess.run", side_effect=[
            response(10, 100), subprocess.TimeoutExpired("probe", 2),
            response(20, 200), response(22, 204),
        ]) as run:
            collector = DiskCollector()
            self.assertEqual(collector.collect()["collection_status"], "ok")
            self.assertEqual(collector.collect()["collection_status"], "unavailable")
            self.assertEqual(collector.collect()["io_stats"]["read_iops"], 0)
            self.assertEqual(collector.collect()["io_stats"]["read_iops"], 2)
            self.assertEqual(run.call_args.kwargs["timeout"], 2.0)

    def test_process_failure_returns_missing_disk(self):
        with patch("sensors.disk.subprocess.run", side_effect=subprocess.CalledProcessError(1, "probe")):
            self.assertEqual(DiskCollector().collect()["collection_status"], "unavailable")
