"""Evaluate the collector's unchanged ATA rule on disjoint 7-day forecast windows."""
import csv
import datetime
import io
import json
from pathlib import Path
import sys
import zipfile
from collections import Counter

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'collector'))
from sensors.drive_risk import sector_warning


def evaluate(path):
    stats = Counter()
    leads = Counter()
    with zipfile.ZipFile(path) as archive:
        files = sorted(f for f in archive.namelist() if f.startswith('2013/') and f.endswith('.csv'))
        dates = [datetime.date.fromisoformat(Path(f).stem) for f in files]
        assert all((b-a).days == 1 for a, b in zip(dates, dates[1:]))
        pending = {}
        for i, file in enumerate(files):
            next_window = {}
            with archive.open(file) as stream:
                reader = csv.reader(io.TextIOWrapper(stream, encoding='utf-8-sig'))
                header = next(reader)
                serial, model, label, a, b = [header.index(key) for key in (
                    'serial_number', 'model', 'failure', 'smart_197_raw', 'smart_198_raw')]
                for row in reader:
                    key = (row[serial], row[model])
                    failed = row[label] == '1'
                    if failed:
                        stats['all_failures'] += 1
                    if key in pending and (failed or i % 7 == 0):
                        prediction = pending.pop(key)
                        if failed:
                            stats['tp' if prediction else 'fn'] += 1
                            if prediction:
                                leads[i % 7 or 7] += 1
                        else:
                            stats['fp' if prediction else 'tn'] += 1
                    if i % 7 == 0 and i + 7 < len(files) and row[label] == '0':
                        signal = sector_warning(int(row[a]) if row[a] else None, int(row[b]) if row[b] else None)
                        if signal is None:
                            stats['missing_sensors'] += 1
                        else:
                            next_window[key] = signal
            if i % 7 == 0:
                stats['missing_followup'] += len(pending)
                pending = next_window
    if not stats['tp'] + stats['fn']:
        raise ValueError('No eligible failures')
    return dict(start=str(dates[0]), end=str(dates[-1]), days=len(files), **stats,
                lead_days=dict(sorted(leads.items())),
                precision=stats['tp']/max(1, stats['tp']+stats['fp']),
                recall=stats['tp']/(stats['tp']+stats['fn']),
                false_positive_rate=stats['fp']/max(1, stats['fp']+stats['tn']))


if __name__ == '__main__':
    print(json.dumps(evaluate(sys.argv[1]), indent=2))
