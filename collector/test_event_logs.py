import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import pywintypes

from edge_preprocessor import OfflineBuffer
from sensors.event_logs import WindowsEventLogCollector


class WindowsEventLogCollectorTest(unittest.TestCase):
    def test_backfills_bugcheck_and_storage_but_not_unrelated_event_ids(self):
        now = datetime.datetime.now(datetime.timezone.utc)
        records = [
            SimpleNamespace(RecordNumber=i, TimeGenerated=now - datetime.timedelta(days=age),
                            SourceName=source, EventID=code, EventType=1, StringInserts=("0x00000101",))
            for i, source, code, age in [
                (5, "Microsoft-Windows-Hyper-V-Hypervisor", 129, 1),
                (4, "storahci", 129, 2),
                (3, "Microsoft-Windows-WER-SystemErrorReporting", 1001, 12),
                (2, "BugCheck", 1001, 20),
                (1, "BugCheck", 1001, 31),
            ]
        ]
        with (
            patch("sensors.event_logs.win32evtlog.OpenEventLog"),
            patch("sensors.event_logs.win32evtlog.ReadEventLog", side_effect=[records, []]),
            patch("sensors.event_logs.win32evtlog.CloseEventLog"),
        ):
            events, cursor = WindowsEventLogCollector().collect()
        self.assertEqual(cursor, 5)
        self.assertEqual([e["record_number"] for e in events], [2, 3, 4])

    def test_event_timestamp_includes_utc_offset(self):
        event = SimpleNamespace(
            RecordNumber=10,
            TimeGenerated=datetime.datetime.now().replace(microsecond=0),
            SourceName="WHEA-Logger",
            EventID=19,
            EventType=2,
            StringInserts=("Test event",),
        )
        with (
            patch("sensors.event_logs.win32evtlog.OpenEventLog") as open_log,
            patch("sensors.event_logs.win32evtlog.ReadEventLog", side_effect=[[event], []]),
            patch("sensors.event_logs.win32evtlog.CloseEventLog"),
        ):
            records, cursor = WindowsEventLogCollector().collect()

        open_log.assert_called_once_with(None, "System")
        self.assertEqual(cursor, 10)
        self.assertEqual(len(records), 1)
        timestamp = datetime.datetime.fromisoformat(records[0]["time"])
        self.assertEqual(timestamp.utcoffset(), datetime.timedelta(0))
        self.assertEqual(timestamp.timestamp(), event.TimeGenerated.timestamp())

    def test_restart_recovers_old_events_and_keeps_them_until_delivery(self):
        boot = SimpleNamespace(
            RecordNumber=21,
            TimeGenerated=datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=2),
            SourceName="Microsoft-Windows-Kernel-Power",
            EventID=41,
            EventType=0,
            StringInserts=(),
        )
        with (
            TemporaryDirectory() as directory,
            patch("sensors.event_logs.win32evtlog.OpenEventLog"),
            patch("sensors.event_logs.win32evtlog.ReadEventLog", side_effect=[[boot], [], [boot]]),
            patch("sensors.event_logs.win32evtlog.CloseEventLog"),
        ):
            db_path = str(Path(directory) / "buffer.sqlite")
            buffer = OfflineBuffer(db_path)
            buffer.save_event_cursor(20)
            events, cursor = WindowsEventLogCollector(lookback_seconds=60).collect(buffer.load_event_cursor())
            self.assertEqual([event["event_type"] for event in events], ["Error"])
            buffer.save_event_cursor(cursor, {"hardware_errors": events})
            self.assertEqual(buffer.flush(lambda _: False), 0)

            restarted = OfflineBuffer(db_path)
            self.assertEqual(restarted.load_event_cursor(), 21)
            self.assertEqual(WindowsEventLogCollector().collect(restarted.load_event_cursor()), ([], 21))
            received = []

            def deliver(payload):
                received.extend(payload["hardware_errors"])
                return True

            self.assertEqual(restarted.flush(deliver), 1)
            self.assertEqual(received, events)
            self.assertEqual(restarted.pending_count(), 0)

    def test_failed_read_does_not_advance_cursor(self):
        event = SimpleNamespace(
            RecordNumber=21,
            TimeGenerated=datetime.datetime.now(datetime.timezone.utc),
            SourceName="WHEA-Logger",
            EventID=19,
            EventType=2,
            StringInserts=(),
        )
        with (
            patch("sensors.event_logs.win32evtlog.OpenEventLog"),
            patch("sensors.event_logs.win32evtlog.ReadEventLog", side_effect=[
                [event], pywintypes.error(6, "ReadEventLog", "Invalid handle"), [event], [],
            ]),
            patch("sensors.event_logs.win32evtlog.CloseEventLog"),
        ):
            collector = WindowsEventLogCollector()
            with self.assertLogs("sensors.event_logs", level="WARNING"):
                self.assertEqual(collector.collect(20), ([], 20))
            events, cursor = collector.collect(20)
            self.assertEqual((len(events), cursor), (1, 21))

    def test_backlog_checkpoint_stops_at_last_event_in_batch(self):
        entries = [SimpleNamespace(
            RecordNumber=number,
            TimeGenerated=datetime.datetime.now(datetime.timezone.utc),
            SourceName="WHEA-Logger",
            EventID=19,
            EventType=2,
            StringInserts=(),
        ) for number in range(16, 0, -1)]
        with (
            patch("sensors.event_logs.win32evtlog.OpenEventLog"),
            patch("sensors.event_logs.win32evtlog.ReadEventLog", side_effect=[entries, entries]),
            patch("sensors.event_logs.win32evtlog.CloseEventLog"),
        ):
            reader = WindowsEventLogCollector()
            first, cursor = reader.collect(1)
            second, cursor = reader.collect(cursor)

        self.assertEqual(len(first), 12)
        self.assertEqual([event["record_number"] for event in first + second], list(range(2, 17)))
        self.assertEqual(cursor, 16)
