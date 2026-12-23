"""Anonymous SMART report reader. Keep raw inputs and matching keys in temporary storage."""
from collections import Counter
import re
import sys
from pathlib import Path
from zipfile import ZipFile
import pandas as pd

FIELDS = {
    'critical':'Critical Warning', 'temperature':'Temperature', 'spare':'Available Spare',
    'wear':'Percentage Used', 'hours':'Power On Hours', 'errors':'Media and Data Integrity Errors',
    'unsafe':'Unsafe Shutdowns', 'writes':'Data Units Written', 'cycles':'Power Cycles',
    'reads':'Data Units Read', 'busy':'Controller Busy Time'
}
PATTERNS = {key:re.compile('^'+name+r':\s*(0x[0-9A-Fa-f]+|[0-9,]+)',re.M)
            for key,name in FIELDS.items()}
STATUS = re.compile(r'^SMART overall-health self-assessment test result:\s*(FAILED|PASSED)',re.M)
DATE = re.compile(r'^Local Time is:\s*\w+\s+(\w+\s+\d+)\s+[\d:]+\s+(\d{4})',re.M)


def parse(text):
    status, stamp = STATUS.search(text), DATE.search(text)
    if not status or not stamp:
        return None
    result = {'date':stamp[1]+' '+stamp[2], 'failed':int(status[1]=='FAILED')}
    for key,regex in PATTERNS.items():
        match = regex.search(text)
        if match:
            result[key] = int(match[1].replace(',',''),16 if key=='critical' else 10)
    return result


def extract(path):
    rows = []
    with ZipFile(path) as z:
        names = [n for n in z.namelist() if '/NVMe/' in n and not n.endswith('/')]
        ids = Counter(n.split('/')[-1] for n in names)
        for n in names:
            key = n.split('/')[-1]
            if ids[key] != 1:
                continue
            row = parse(z.read(n).decode('utf8','replace'))
            if row:
                rows.append(dict(drive=key,model=n.split('/')[-2],**row))
    d = pd.DataFrame(rows)
    d.date = pd.to_datetime(d.date,format='%b %d %Y',errors='coerce')
    d = d[d.date.between('2010-01-01','2026-01-09')]
    print(path.name,len(names),len(d),d.failed.sum(),d.groupby(d.date.dt.year).failed.agg(['sum','size']))
    print(pd.crosstab(d.critical,d.failed).head(12))
    d.to_csv(path.with_suffix('.csv'),index=False)


if __name__ == '__main__':
    for arg in sys.argv[1:]:
        extract(Path(arg))
