"""Rebuild the 7-day windows of validate_smart.py, also keeping censored rows for alert budgeting."""
from datetime import date, timedelta
from pathlib import Path
from zipfile import ZipFile
import sys
import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'collector'))
from sensors.drive_risk import sector_warning

ATTRS = (1, 5, 9, 194, 197, 198)
RAW = ['smart_%d_raw' % n for n in ATTRS]


def prepare(path):
    windows = []
    previous = yesterday = active = None
    with ZipFile(path) as archive:
        files = {date.fromisoformat(Path(f).stem): f for f in archive.namelist()
                 if f.endswith('.csv') and Path(f).stem[:4].isdigit() and '__MACOSX' not in f}
        dates = sorted(files)
        print('dates', len(dates), dates[0], dates[-1], flush=True)
        for day in dates:
            i = (day - dates[0]).days
            anchor = i % 7 == 0
            collect = anchor or i % 7 == 6
            keys = ['serial_number', 'model', 'failure'] + (RAW if collect else [])
            with archive.open(files[day]) as f:
                df = pd.read_csv(f, usecols=lambda name: name in keys, keep_default_na=False, na_values=[''],
                                 dtype={'serial_number': str, 'model': str})
            # A serial/model pair is used for joins and splitting, never as a feature.
            df['drive'] = df.pop('serial_number').fillna('') + '|' + df.model.fillna('')
            df = df.drop_duplicates('drive', keep='first').set_index('drive')
            if active is not None:
                failed = df.index[df.failure == 1]
                hits = active.index.intersection(failed)
                active.loc[hits, 'lead'] = (day - active_day).days
                if day >= active_day + timedelta(days=7):
                    if day == active_day + timedelta(days=7):
                        active.loc[active.lead.isna() & active.index.isin(df.index), 'lead'] = 0
                    windows.append(active.reset_index())
                    active = None
            if not collect:
                continue
            raw = df.reindex(columns=RAW).astype('float64')
            raw.columns = ['s%d' % n for n in ATTRS]
            if not anchor:
                raw.attrs['date'] = day
                yesterday = raw
                continue
            if day + timedelta(days=7) > dates[-1]:
                break
            ok = (df.failure == 0) & raw[['s197','s198']].notna().any(axis=1)
            active = raw.loc[ok].copy()
            active_day = day
            active['date'] = day.isoformat()
            active['model'] = df.loc[ok, 'model']
            active['lead'] = np.nan
            active['rule'] = [sector_warning(None if np.isnan(a) else a, None if np.isnan(b) else b)
                              for a,b in zip(active.s197, active.s198)]
            for lag, old in [(1, yesterday), (7, previous)]:
                if old is None or old.attrs.get('date') != day - timedelta(days=lag):
                    continue
                change = raw.loc[ok] - old.reindex(active.index)
                for key in change.columns:
                    active[f'd{lag}_{key}'] = change[key]
            raw.attrs['date'] = day
            previous = raw
            if i % 70 == 0:
                print(day, len(active), flush=True)
    result = pd.concat(windows, ignore_index=True)
    # Cache data only; do not serialize serial numbers into fitted models or result files.
    result['drive'] = pd.util.hash_pandas_object(result.drive, index=False)
    print('rows, failures, censored:', len(result), (result.lead > 0).sum(), result.lead.isna().sum())
    np.savez_compressed(path.with_suffix('.npz'), **{k: result[k].to_numpy(dtype=str) if k in ('model', 'date') else result[k].to_numpy() for k in result})


if __name__ == '__main__':
    prepare(Path(sys.argv[1]))
