"""Deduplicated Windows System Event Log collector for WHEA and hardware errors."""

import datetime
import logging
from collections import deque
from typing import Any, Dict, List, Optional

import pywintypes
import win32evtlog

logger = logging.getLogger(__name__)
MAX_EVENTS_PER_SNAPSHOT = 12

HARDWARE_SOURCES = (
    "WHEA",
    "KERNEL-POWER",
    "KERNEL-BOOT",
    "DISK",
    "NTFS",
    "NVLDDMKM",
    "DISPLAY",
    "AMDKMDAG",
    "AMDWDDMG",
    "IGFX",
    "RESOURCE-EXHAUSTION-DETECTOR",
    "VOLMGR",
    "VOLSNAP",
    "BUGCHECK",
    "STORAHCI",
    "STORNVME",
    "IASTOR",
    "THERMALZONE",
)

EVENT_TYPE_MAP = {
    1: "Error",
    2: "Warning",
}


class WindowsEventLogCollector:
    """Read hardware failures from the local System event log."""

    def __init__(self, lookback_seconds: int = 30 * 86_400) -> None:
        self._lookback_seconds = lookback_seconds
        self._read_failed = False

    def collect(self, after_record: Optional[int] = None) -> tuple[List[Dict[str, Any]], Optional[int]]:
        """Return events and a checkpoint for the last complete read."""
        flags = win32evtlog.EVENTLOG_BACKWARDS_READ | win32evtlog.EVENTLOG_SEQUENTIAL_READ
        # Keep the oldest unread errors so a backlog is sent in order across samples.
        collected: deque[Dict[str, Any]] = deque(maxlen=MAX_EVENTS_PER_SNAPSHOT)
        has_more = False
        cutoff = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(seconds=self._lookback_seconds)

        hand = None
        try:
            hand = win32evtlog.OpenEventLog(None, "System")
            events = win32evtlog.ReadEventLog(hand, flags, 0)
            if not events:
                return [], after_record
            newest_seen = int(events[0].RecordNumber)
            # A cleared or recreated log can have a lower record number.
            cursor = after_record if after_record is not None and after_record <= newest_seen else None
            stop = False

            while events and not stop:
                for event in events:
                    rec_num = int(event.RecordNumber)
                    if cursor is not None and rec_num <= cursor:
                        stop = True
                        break

                    source = (event.SourceName or "").strip()
                    source_name = source.upper()
                    event_id = int(event.EventID) & 0xFFFF
                    event_type = EVENT_TYPE_MAP.get(event.EventType)
                    if event_id == 41 and source_name == "MICROSOFT-WINDOWS-KERNEL-POWER":
                        event_type = "Error"  # The classic API reports this critical event as type 0.

                    hardware_source = any(key in source_name for key in HARDWARE_SOURCES)
                    bugcheck = event_id == 1001 and source_name in (
                        "BUGCHECK", "MICROSOFT-WINDOWS-WER-SYSTEMERRORREPORTING", "WER-SYSTEMERRORREPORTING",
                    )
                    unexpected_shutdown = source_name == "EVENTLOG" and event_id == 6008
                    if event_type and (hardware_source or unexpected_shutdown or bugcheck):
                        event_time = event.TimeGenerated.astimezone(datetime.timezone.utc)
                        if cursor is None and event_time < cutoff:
                            continue
                        inserts = event.StringInserts or ()
                        msg = " | ".join(str(part).strip() for part in inserts if part)
                        has_more = has_more or len(collected) == MAX_EVENTS_PER_SNAPSHOT
                        collected.append(
                            {
                                "record_number": rec_num,
                                "event_id": event_id,
                                "source": source,
                                "event_type": event_type,
                                "time": event_time.isoformat(),
                                "message": msg[:500] if msg else f"{source} EventID {event_id}",
                            }
                        )

                if not stop:
                    events = win32evtlog.ReadEventLog(hand, flags, 0)
        except pywintypes.error as error:
            if not self._read_failed:
                logger.warning("Could not read the Windows System event log: %s", error)
            self._read_failed = True
            return [], after_record
        finally:
            if hand is not None:
                try:
                    win32evtlog.CloseEventLog(hand)
                except pywintypes.error:
                    pass

        self._read_failed = False
        next_record = collected[0]["record_number"] if has_more else newest_seen
        return list(reversed(collected)), next_record
