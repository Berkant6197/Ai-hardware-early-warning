"""Extract allowlisted SATA devices from Backblaze Drive Stats quarterly archives."""
from pathlib import Path
from zipfile import ZipFile
from concurrent.futures import ProcessPoolExecutor
import io
import sys
import csv

# Only known SATA product families. No virtual volumes or generic Seagate SSD.
FAMILIES = (b'CT250MX500SSD1', b'Seagate BarraCuda 120 SSD ZA', b'Seagate BarraCuda SSD ZA',
            b'Seagate IronWolf ZA', b'Seagate FireCuda 120 SSD ZA', b'WDC WDS250G2B0A',
            b'WD Blue SA510 2.5 ', b'MTFDDAV', b'Micron 5300 MTFDDAK', b'Micron 5400 MTFDDAK',
            b'Samsung SSD 850 ', b'Samsung SSD 870 ', b'SSDSCKKB')
ATTRS = (1, 5, 9, 12, 170, 171, 172, 173, 174, 180, 183, 184, 187, 194, 196, 197,
         198, 199, 202, 206, 210, 230, 231, 232, 233, 241, 242)
KEYS = ['date', 'serial_number', 'model', 'failure'] + [f'smart_{i}_raw' for i in ATTRS] + ['smart_202_normalized', 'smart_231_normalized']


def select_day(pair):
    path, name = pair
    with ZipFile(path) as archive:
        data = archive.read(name)
    lines = data.splitlines()
    assert lines[0].startswith(b'date,serial_number,model,capacity_bytes,failure,')
    keep = [lines[0]]
    for line in lines[1:]:
        if line and line.split(b',', 3)[2].strip(b'"').startswith(FAMILIES):
            keep.append(line)
    rows = csv.DictReader(io.StringIO(b'\n'.join(keep).decode()))
    return [[r.get(k, '') for k in KEYS] for r in rows]


def extract(path):
    with ZipFile(path) as archive:
        files = sorted(n for n in archive.namelist() if n.endswith('.csv') and Path(n).name.startswith('20'))
    if not files:
        raise ValueError('No daily data')
    target = path.with_suffix('.sata.csv')
    total = failed = 0
    with ProcessPoolExecutor(3) as pool, target.with_suffix('.part').open('w', newline='') as out:
        writer = csv.writer(out)
        writer.writerow(KEYS)
        for rows in pool.map(select_day, [(path, n) for n in files]):
            writer.writerows(rows)
            total += len(rows)
            failed += sum(r[3] == '1' for r in rows)
    target.with_suffix('.part').replace(target)
    print(target.name, len(files), total, failed, flush=True)


if __name__ == '__main__':
    for arg in sys.argv[1:]:
        extract(Path(arg))
