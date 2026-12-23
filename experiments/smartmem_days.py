"""Read a fixed archive-order sample, checking each ZIP member's CRC."""
import io
from pathlib import Path
import struct
import tempfile
import zlib

import numpy as np
import pandas as pd

ROOT = Path(tempfile.gettempdir())
START = 1704067200
SIZE = 15000


def members(stream):
    while True:
        header = struct.unpack("<4s5H3I2H", stream.read(30))
        assert header[0] == b"PK\x03\x04" and not header[2] & 8
        name = stream.read(header[-2]).decode()
        stream.read(header[-1])
        decoder = zlib.decompressobj(-15)
        remaining = header[7]
        crc = 0
        def chunks():
            nonlocal remaining, crc
            while remaining:
                data = stream.read(min(32768, remaining))
                if not data:
                    raise EOFError(name)
                remaining -= len(data)
                raw = decoder.decompress(data) if header[3] == 8 else data
                crc = zlib.crc32(raw, crc)
                yield raw
            assert crc == header[6], name
        yield name, chunks()


def timestamps(parts):
    rest = b""
    first = True
    for part in parts:
        lines = (rest + part).split(b"\n")
        rest = lines.pop()
        if first:
            assert lines.pop(0).split(b",")[8] == b"LogTime"
            first = False
        for line in lines:
            if line.strip():
                yield int(line.split(b",",9)[8])
    if rest.strip():
        yield int(rest.split(b",",9)[8])


def main(size=SIZE):
    counts = np.zeros((size,152), dtype=np.int64)
    alarms = np.full(size, 999)
    prefix = ROOT/"tez-smartmem-days.npz"
    cached = size > SIZE and prefix.exists()
    if cached:
        with np.load(prefix) as old:
            counts[:SIZE], alarms[:SIZE] = old["counts"], old["alarms"]
    with open(ROOT/"tez-smartmem.zip","rb") as stream:
        entries = members(stream)
        name, parts = next(entries)
        assert name == "failure_ticket.csv"
        tickets = pd.read_csv(io.BytesIO(b"".join(parts)))
        labels = tickets.query("sn_type == 'A'").groupby("sn_name").alarm_time.min()
        i = 0
        if cached:
            # The first 15,000 members were already CRC-checked.
            stream.seek(1181479743)
            i = SIZE
        for name, parts in entries:
            if name.endswith("/"):
                list(parts)
                continue
            assert name.startswith("type_A/")
            days = (np.fromiter(timestamps(parts), dtype=np.int64)-START)//86400
            counts[i] = np.bincount(days[(days>=0)&(days<152)], minlength=152)
            key = Path(name).stem
            if key in labels:
                alarms[i] = (labels[key]-START)//86400
            i += 1
            if i == size:
                break
    np.savez(prefix if size==SIZE else ROOT/f"tez-smartmem-{size}.npz", counts=counts, alarms=alarms)
    print(i, counts.sum(), (alarms<999).sum())


if __name__ == "__main__":
    main()
