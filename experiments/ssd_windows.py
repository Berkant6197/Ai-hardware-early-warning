"""Daily SSD predictions. No later measurement is used as an input."""
import json
from pathlib import Path
import subprocess

import numpy as np
import pandas as pd

DAY = pd.Timedelta(days=1)


def rules():
    script = Path(__file__).with_name('ssd_rules.cjs')
    return np.asarray(json.loads(subprocess.check_output(['node', str(script)])), dtype=bool)


def sata(paths):
    df = pd.concat([pd.read_csv(path, dtype={'serial_number': str}) for path in paths], ignore_index=True)
    # 2022-12-11 appears twice. Keep conflicting duplicates for windows() to reject.
    df = df.drop_duplicates().rename(columns={'serial_number': 'drive'})
    df.columns = [s.replace('smart_', 's').replace('_raw', '') for s in df]
    # SMART 187 is a proxy, not a Windows error count. Never infer wear from generic raw 231.
    df['errors'] = df.s187
    df['wear'] = df.s202.where(df.model.eq('CT250MX500SSD1') & df.s202.between(0, 100))
    df['critical'] = np.nan
    return df


def nvme(path):
    """Input must include all monitored drives, with failure=1 on the actual incident day."""
    df = pd.read_csv(path, dtype={'drive': str})
    fields = ['errors', 'critical', 'wear', 'spare', 'hours', 'temperature', 'unsafe_shutdowns']
    for key in fields:
        df[key] = pd.to_numeric(df[key], errors='raise')
    return df[['date', 'drive', 'model', 'failure'] + fields]


def windows(df, lookup):
    df = df.copy()
    df.date = pd.to_datetime(df.date, format='%Y-%m-%d')
    if df[['drive','date','model']].isna().any().any() or not df.failure.isin([0,1]).all():
        raise ValueError('Invalid identity, date or failure label')
    df['drive'] = df.model + '|' + df.drive.astype(str)
    if df.duplicated(['drive','date']).any():
        raise ValueError('Duplicate drive-day')
    df = df.sort_values(['drive','date']).reset_index(drop=True)
    # An incident retires the drive. Do not train on post-failure readings.
    first = df.date.where(df.failure.eq(1)).groupby(df.drive).transform('min')
    df = df.loc[first.isna() | (df.date <= first)].copy()
    df['lead'] = (first.loc[df.index] - df.date).dt.days
    df = df.set_index(['drive','date'])
    dates = df.index.get_level_values('date')
    ids = df.index.get_level_values('drive')

    def shifted(days):
        return pd.MultiIndex.from_arrays([ids, dates + days * DAY])

    # Require complete future coverage up to the incident or through day seven.
    follow = np.ones(len(df), dtype=bool)
    for i in range(1,8):
        follow &= shifted(i).isin(df.index) | df.lead.lt(i).to_numpy()
    df['lead'] = df.lead.where(df.lead.between(1,7), 0).where(follow)
    cols = [k for k in df if k not in ('model','failure','lead')]
    base = df[cols].astype('float32')
    if (base < 0).any().any():
        raise ValueError('Negative sensor counter')
    parts = [base]
    for lag in (1,7):
        old = base.reindex(shifted(-lag))
        old.index = base.index
        parts.append((base - old).add_prefix(f'd{lag}_'))
    x = pd.concat(parts, axis=1)
    mask = (base.errors.gt(0).astype(int) + 2 * base.wear.between(90,255).astype(int)
            + 4 * base.critical.gt(0).astype(int))
    table = df[['model','lead']].copy()
    table['rule'] = lookup[mask.to_numpy()]
    # Critical flags and increasing error counts always have priority.
    table['urgent'] = base.critical.gt(0) | x.d1_errors.gt(0)
    table['observable'] = base[['errors','wear','critical']].notna().any(axis=1)
    ok = df.failure.eq(0) & base.notna().any(axis=1)
    return table[ok].reset_index(), x[ok].reset_index(drop=True)
