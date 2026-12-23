"""Slow, optional Windows diagnostics. No dump bytes, serial numbers or stacks leave the collector."""
from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import struct
import subprocess
import time

from sensors.drive_risk import sector_warning

PROBE = r"""
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$drives = @()
$batteries = @()
$diskState = 'ok'
$batteryState = 'ok'
$ata = @(Get-CimInstance -Namespace root/wmi -ClassName MSStorageDriver_FailurePredictData -ErrorAction SilentlyContinue)
$physical = @(Get-CimInstance Win32_DiskDrive -ErrorAction SilentlyContinue)
try {
  foreach ($d in Get-PhysicalDisk) {
    $r = $null
    try { $r = $d | Get-StorageReliabilityCounter } catch { $diskState = 'partial' }
    $serial = ([string]$d.SerialNumber).Trim()
    $match = @($physical | Where-Object { $serial -and ([string]$_.SerialNumber).Trim() -eq $serial })
    $bytes = $null
    if ($match.Count -eq 1 -and ([string]$d.MediaType -eq 'HDD' -or [string]$d.BusType -eq 'SATA')) {
      $id = $match[0].PNPDeviceID
      $data = @($ata | Where-Object { $_.InstanceName -eq ($id + '_0') })
      if ($data.Count -eq 1) { $bytes = $data[0].VendorSpecific }
    }
    $index = $null
    if ([string]$d.BusType -eq 'NVMe' -and $match.Count -eq 1) { $index = $match[0].Index }
    $drives += @{key=[string]$d.UniqueId; serial=$serial; model=[string]$d.FriendlyName; nvme=$index;
      kind=[string]$d.MediaType; health=[string]$d.HealthStatus; bytes=$bytes;
      wear=$r.Wear; hours=$r.PowerOnHours; reads=$r.ReadErrorsUncorrected; writes=$r.WriteErrorsUncorrected}
  }
} catch { $diskState = 'unavailable' }
try {
  $design = @(Get-CimInstance -Namespace root/wmi -ClassName BatteryStaticData)
  $full = @(Get-CimInstance -Namespace root/wmi -ClassName BatteryFullChargedCapacity)
  foreach ($b in $design) {
    $f = @($full | Where-Object { $_.InstanceName -eq $b.InstanceName })
    if ($f.Count -eq 1) {
      $batteries += @{key=$b.InstanceName; design=$b.DesignedCapacity; full=$f[0].FullChargedCapacity}
    }
  }
} catch { $batteryState = 'unavailable' }
@{disks=$drives; batteries=$batteries; diskState=$diskState; batteryState=$batteryState} | ConvertTo-Json -Compress -Depth 5
"""


def process(args, timeout):
    return subprocess.run(args, capture_output=True, timeout=timeout, creationflags=subprocess.CREATE_NO_WINDOW,
                          check=True).stdout.decode("utf-8", errors="replace")


def identifier(value):
    return hashlib.sha256(value.encode()).hexdigest()[:24] if value else None


def decode_nvme(log):
    def counter(offset):
        return int.from_bytes(log[offset:offset+16], 'little')
    kelvin = int.from_bytes(log[1:3], 'little')
    return dict(wear=log[5], critical=log[0], spare=log[3],
                temperature=kelvin-273 if 273 <= kelvin <= 398 else None,
                unitsRead=counter(32), unitsWritten=counter(48), busy=counter(96),
                cycles=counter(112), hours=counter(128), unsafe=counter(144),
                mediaErrors=counter(160), source='NVMe SMART')


def nvme_health(index):
    """Read SMART/Health log page 02 via IOCTL_STORAGE_QUERY_PROPERTY (no write access)."""
    import win32file
    handle = win32file.CreateFile(r"\\.\PhysicalDrive" + str(int(index)), 0, 3, None, 3, 0, None)
    try:
        for property_id in (49, 50):  # adapter, device protocol-specific property
            query = struct.pack("<12I", property_id, 0, 3, 2, 2, 0, 40, 512, 0, 0, 0, 0) + bytes(512)
            try:
                data = win32file.DeviceIoControl(handle, 0x2D1400, query, len(query))
            except Exception:
                continue
            if len(data) < 48:
                continue
            version, size, protocol, kind, _, _, offset, length = struct.unpack_from("<8I", data)
            log = data[8 + offset:8 + offset + length]
            if (version, size, protocol, kind) == (48, 48, 3, 2) and offset >= 40 and len(log) >= 512 and any(log):
                return decode_nvme(log)
    finally:
        handle.Close()
    return {}


def parse_drive(row):
    index = row.pop("nvme", None)
    row["source"] = "Windows Storage"
    if index is not None:
        try:
            row.update(nvme_health(index))
        except Exception:
            logging.warning("NVMe log not accessible, using Windows counters")
    data = row.pop("bytes", None)
    serial = row.pop("serial", None)
    row["key"] = identifier(row.get("key") or serial)
    if row.get('kind') == 'SSD' and index is None and isinstance(data, list) and len(data) >= 362:
        allowed = {5,9,12,171,172,174,184,187,194,196,197,198,199,202,206,210,231,232,233,241,242}
        ata = {str(data[i]): int.from_bytes(data[i+5:i+11], 'little')
               for i in range(2, 362, 12) if data[i] in allowed}
        if ata:
            row.update(ata=ata, source='SATA SMART')
    if row.get("kind") == "HDD" and isinstance(data, list) and len(data) >= 362:
        for i in range(2, 362, 12):
            if data[i] in (5, 197, 198):
                row["smart" + str(data[i])] = int.from_bytes(data[i+5:i+11], "little")
    row["sectorWarning"] = sector_warning(row.get("smart197"), row.get("smart198"))
    return row


def parse_debugger(text):
    def field(pattern):
        match = re.search(pattern, text, re.I | re.M)
        return match[1].strip() if match and "wrong.symbols" not in match[1].lower() else None

    code = field(r"^Bugcheck code\s+([0-9a-f]{1,8})\b") or field(r"^BUGCHECK_CODE:\s+([0-9a-f]{1,8})\b")
    if not code:
        return {"status": "unreadable"}
    return {"status": "ok", "code": f"0x{int(code,16):08X}",
            "process": field(r"^PROCESS_NAME:\s+([\w. -]{1,90})"),
            "image": field(r"^IMAGE_NAME:\s+([\w.-]{1,90})"),
            "processor": field(r"^FAULTING_PROCESSOR:\s+([0-9a-f]+)\b"),
            "limited": "Mini Kernel Dump" in text or "triage dump" in text.lower()}


def dump_reports(cache):
    folder = Path(os.environ["SystemRoot"]) / "Minidump"
    debugger = Path(os.environ["LOCALAPPDATA"]) / "Microsoft/WindowsApps/kdX64.exe"
    if not folder.is_dir():
        return [], "no_folder"
    files = sorted((p for p in folder.glob("*.dmp") if not p.is_symlink() and
                    re.fullmatch(r"[\d-]+\.dmp", p.name, re.I)), key=lambda p: p.stat().st_mtime, reverse=True)
    if files and not debugger.exists():
        return [], "no_debugger"
    reports = []
    for path in files[:4]:
        stat = path.stat()
        key = (path.name, stat.st_size, stat.st_mtime_ns)
        if key not in cache:
            try:
                # Use the installed local symbol cache. Never send a dump to a remote service.
                output = process([str(debugger), "-z", str(path), "-y",
                                  str(Path(os.environ["ProgramData"]) / "dbg/sym"),
                                  "-c", ".bugcheck; !analyze -v; q"], 45)
                report = parse_debugger(output)
            except (OSError, subprocess.SubprocessError):
                report = {"status": "unreadable"}
            if report["status"] == "ok":
                cache[key] = report
        else:
            report = cache[key]
        reports.append({**report, "writtenMs": int(stat.st_mtime * 1000)})
    return reports, "ok"


def probe(cache):
    result = {"disks": [], "batteries": [], "diskState": "unavailable", "batteryState": "unavailable"}
    try:
        shell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
        result = json.loads(process([str(shell), "-NoProfile", "-NonInteractive", "-Command", PROBE], 35).lstrip("\ufeff"))
        result["disks"] = [parse_drive(row) for row in result["disks"]]
        for row in result["batteries"]:
            row["key"] = identifier(row["key"])
    except (OSError, ValueError, subprocess.SubprocessError):
        logging.warning("Windows storage/battery query unavailable")
    try:
        result["dumps"], result["dumpState"] = dump_reports(cache)
    except OSError:
        result["dumps"], result["dumpState"] = [], "unavailable"
    result["measuredAt"] = dt.datetime.now(dt.timezone.utc).isoformat()
    return result


class DiagnosticsCollector:
    def __init__(self):
        self.pool = ThreadPoolExecutor(max_workers=1)
        self.cache = {}
        self.job = None
        self.next_check = 0

    def poll(self, force=False, wait=False):
        if self.job is None and (force or time.monotonic() >= self.next_check):
            self.job = self.pool.submit(probe, self.cache)
            self.next_check = time.monotonic() + 900
        if self.job and (wait or self.job.done()):
            job, self.job = self.job, None
            try:
                return job.result()
            except Exception:
                logging.exception("Optional diagnostics failed")
        return None
