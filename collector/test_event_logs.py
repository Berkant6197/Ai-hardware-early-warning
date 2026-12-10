import datetime
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from sensors.event_logs import WindowsEventLogCollector


class WindowsEventLogCollectorTest(unittest.TestCase):
    def test_event_timestamp_includes_utc_offset(self):
        event = SimpleNamespace(
            RecordNumber=10,
            TimeGenerated=int(datetime.datetime.now(datetime.timezone.utc).timestamp()),
            SourceName="WHEA-Logger",
            EventID=19,
            EventType=2,
            StringInserts=("Test event",),
        )
        with (
            patch("sensors.event_logs.win32evtlog.OpenEventLog"),
            patch("sensors.event_logs.win32evtlog.ReadEventLog", side_effect=[[event], []]),
            patch("sensors.event_logs.win32evtlog.CloseEventLog"),
        ):
            records = WindowsEventLogCollector().collect()

        self.assertEqual(len(records), 1)
        timestamp = datetime.datetime.fromisoformat(records[0]["time"])
        self.assertEqual(timestamp.utcoffset(), datetime.timedelta(0))
        self.assertEqual(int(timestamp.timestamp()), event.TimeGenerated)
