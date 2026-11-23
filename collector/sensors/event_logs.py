"""Deduplicated Windows System Event Log collector for WHEA and hardware errors."""

import datetime
from typing import Any, Dict, List, Optional

import win32evtlog

HARDWARE_SOURCES = (
    "WHEA",
    "KERNEL-POWER",
    "DISK",
    "NTFS",
    "NVLDDMKM",
    "DISPLAY",
    "VOLMGR",
    "BUGCHECK",
    "THERMALZONE",
)

EVENT_TYPE_MAP = {
    1: "Error",
    2: "Warning",
    4: "Information",
    8: "AuditSuccess",
    16: "AuditFailure",
}


class WindowsEventLogCollector:
    """Tracks EventLog RecordNumber cursor so hardware events are never duplicated."""

    def __init__(self, lookback_seconds: int = 60) -> None:
        self._last_record_number: Optional[int] = None
        self._lookback_seconds = lookback_seconds

    def collect(self) -> List[Dict[str, Any]]:
        """Read new hardware-related events from the Windows System event log."""
        flags = win32evtlog.EVENTLOG_BACKWARDS_READ | win32evtlog.EVENTLOG_SEQUENTIAL_READ
        collected: List[Dict[str, Any]] = []
        newest_seen: Optional[int] = None
        cutoff = datetime.datetime.now() - datetime.timedelta(seconds=self._lookback_seconds)

        hand = None
        try:
            hand = win32evtlog.OpenEventLog("localhost", "System")
            events = win32evtlog.ReadEventLog(hand, flags, 0)
            stop = False

            while events and not stop:
                for event in events:
                    rec_num = int(event.RecordNumber)
                    if newest_seen is None or rec_num > newest_seen:
                        newest_seen = rec_num

                    if self._last_record_number is not None:
                        if rec_num <= self._last_record_number:
                            stop = True
                            break
                    else:
                        event_time = datetime.datetime.fromtimestamp(int(event.TimeGenerated))
                        if event_time < cutoff:
                            stop = True
                            break

                    source = (event.SourceName or "").strip()
                    if any(key in source.upper() for key in HARDWARE_SOURCES):
                        event_id = int(event.EventID) & 0xFFFF
                        event_time = datetime.datetime.fromtimestamp(int(event.TimeGenerated))
                        inserts = event.StringInserts or ()
                        msg = " | ".join(str(part).strip() for part in inserts if part)
                        collected.append(
                            {
                                "record_number": rec_num,
                                "event_id": event_id,
                                "source": source,
                                "event_type": EVENT_TYPE_MAP.get(event.EventType, "Unknown"),
                                "time": event_time.isoformat(),
                                "message": msg[:500] if msg else f"{source} EventID {event_id}",
                            }
                        )

                if not stop:
                    events = win32evtlog.ReadEventLog(hand, flags, 0)
        except Exception:
            pass
        finally:
            if hand is not None:
                try:
                    win32evtlog.CloseEventLog(hand)
                except Exception:
                    pass

        if newest_seen is not None:
            self._last_record_number = newest_seen

        collected.reverse()
        return collected
