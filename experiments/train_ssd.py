"""Compare the existing rule, logistic model and hybrid on separate time periods."""
import os
os.environ.setdefault('OPENBLAS_NUM_THREADS', '1')
os.environ.setdefault('OMP_NUM_THREADS', '3')
from pathlib import Path
import argparse
import json
import tempfile

import joblib
import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedGroupKFold
from ssd_windows import windows, sata, nvme, rules, DAY

ROOT = Path(__file__).resolve().parent / 'results' / 'ssd_ml'
TEMP = Path(tempfile.gettempdir())
TRAIN = ['Q4_2022', 'Q1_2023']
VALID = ['Q2_2023']
TEST = ['Q4_2025','Q1_2026','Q2_2026','Q3_2026']


def data(names, lookup, folder):
    source = sata([folder / f'tez-{q}.sata.csv' for q in names])
    print(names, len(source), 'incidents', int(source.failure.sum()), flush=True)
    return windows(source, lookup)


def inputs(x):
    # Bound vendor-specific counters. Missing readings contribute no evidence.
    keys = ['s5','s9','s12','s171','s172','s174','s184','s187','s194','s196','s197',
            's198','s199','s202','s206','s210','s231','s232','s233','s241','s242',
            'wear','critical','spare','hours','temperature','unsafe_shutdowns','errors']
    keys = [k for k in keys if k in x and not (k == 's187' and 'errors' in x)]
    names = [p+k for p in ('','d1_','d7_') for k in keys]
    z = x[names].fillna(0).to_numpy(dtype=np.float32)
    return pd.DataFrame(np.sign(z)*np.log1p(np.abs(z)).clip(max=12), columns=names)


def fit(x, y):
    if len(np.unique(y)) < 2:
        raise ValueError('Training needs confirmed failures and negatives')
    # Strong regularization for few failures. Scores are not calibrated probabilities.
    model = LogisticRegression(C=0.02, max_iter=400, solver='liblinear', random_state=73)
    return model.fit(x, y)


def combined(table, scores):
    # A rule warning multiplies model odds by four. Never suppress a new error or critical bit.
    return np.where(table.urgent, np.inf, scores + np.log(4)*table.rule.to_numpy())


def threshold(table, scores):
    # Budget at most half as many false positive days on the validation period.
    # New errors/critical alerts bypass this cap even when the budget is exhausted.
    neg = table.lead.eq(0).to_numpy()
    limit = int(table.rule.to_numpy()[neg].sum()) // 2
    values = scores[neg]
    if not len(values):
        raise ValueError('No validation negatives')
    cutoff = np.partition(values, -limit-1)[-limit-1]
    return float(np.nextafter(cutoff, np.inf)) if np.isfinite(cutoff) else float(np.finfo(float).max)


def metric(table, flag):
    flag = np.asarray(flag, dtype=bool)
    pos = table.lead.gt(0).to_numpy()
    neg = table.lead.eq(0).to_numpy()
    times = table.loc[pos & flag].groupby('drive').lead.max()
    n = table.loc[pos].drive.nunique()
    tp, fp = int((flag & pos).sum()), int((flag & neg).sum())
    return dict(issued=int(flag.sum()), unverified=int((flag & ~(pos | neg)).sum()),
                alert_drives=table.loc[flag,'drive'].nunique(),
                false_day_drives=table.loc[flag & neg,'drive'].nunique(),
                hit_drives=len(times), misses=n-len(times), recall=len(times)/n if n else None,
                true_days=tp, false_days=fp, fpr=fp/int(neg.sum()) if neg.any() else None,
                precision=tp/(tp+fp) if tp+fp else None,
                days_before=[int(times.eq(d).sum()) for d in range(1,8)])


def reminders(table, flag):
    """Limit repeats within a continuing alert. A new error or critical flag overrides the delay."""
    flag = np.asarray(flag, dtype=bool)
    keep = np.zeros(len(table),dtype=bool)
    days = table.date.to_numpy().astype('datetime64[D]').astype(int)
    urgent = table.urgent.to_numpy()
    drives = table.drive.to_numpy()
    previous, last = {}, {}
    for i in np.flatnonzero(flag):
        key, day = drives[i], days[i]
        if urgent[i] or previous.get(key) != day-1 or day-last[key] >= 7:
            keep[i] = True
            last[key] = day
        previous[key] = day
    return keep


def evaluate(t, scores, limits):
    flags = {'rule': t.rule.to_numpy(), 'ml': scores >= limits['ml'],
             'hybrid': combined(t,scores) >= limits['hybrid']}
    result = dict(drives=t.drive.nunique(), days=len(t), unknown=int(t.lead.isna().sum()),
                  covered=int(t.observable.sum()), failures=t.loc[t.lead.gt(0)].drive.nunique())
    for name, flag in flags.items():
        result[name] = metric(t, flag)
        result[name+'_weekly'] = metric(t, reminders(t,flag))
    return result


def calibrate(t, scores):
    return {'ml':threshold(t,scores), 'hybrid':threshold(t,combined(t,scores))}


def grouped(t, x):
    # Held-out physical drives, including separate groups for threshold selection.
    y = t.lead.gt(0).to_numpy()
    groups = t.drive.to_numpy()
    fold = np.full(len(t), -1)
    for i, (_, ix) in enumerate(StratifiedGroupKFold(5, shuffle=True, random_state=37).split(x,y,groups)):
        fold[ix] = i
    decisions = {k:np.zeros(len(t),bool) for k in ('ml','hybrid')}
    oof = np.full(len(t),np.nan)
    for i in range(5):
        va = fold == (i+1)%5
        test = fold == i
        tr = ~(va | test) & t.lead.notna().to_numpy()
        assert not set(groups[tr]) & set(groups[test])
        model = fit(x[tr], y[tr])
        limits = calibrate(t[va],model.decision_function(x[va]))
        scores = model.decision_function(x[test])
        oof[test] = scores
        decisions['ml'][test] = scores >= limits['ml']
        decisions['hybrid'][test] = combined(t[test],scores) >= limits['hybrid']
    assert np.isfinite(oof).all()
    return {k:metric(t,v) for k,v in dict(rule=t.rule, **decisions).items()}, calibrate(t,oof)


def run(train, valid, test, out, reload=False):
    out.mkdir(exist_ok=True,parents=True)
    path = out / 'model.joblib'
    report = {}
    if not reload:
        a,x = train()
        b,z = valid()
        if a.date.max() >= b.date.min():
            raise ValueError('Training and validation periods overlap')
        x, z = inputs(x), inputs(z)
        ok = a.lead.notna()
        model = fit(x[ok], a.lead[ok].gt(0))
        scores = model.decision_function(z)
        limits = calibrate(b,scores)
        report['training'] = dict(days=len(a), known=int(ok.sum()), drives=a.drive.nunique(),
                                  failures=a.loc[a.lead.gt(0),'drive'].nunique())
        report['validation'] = evaluate(b,scores,limits)
        if a.loc[a.lead.gt(0),'drive'].nunique() >= 5:
            report['training_group_cv'], cv_limits = grouped(a,x)
            # Secondary temporal replay using only thresholds from the earlier training period.
            report['early_thresholds'] = cv_limits
            report['early_replay'] = evaluate(b,scores,cv_limits)
        print('validation',report['validation'],flush=True)
        joblib.dump(dict(model=model, limits=limits, last=b.date.max(), rules=rules()),path,compress=3)
        (out/'development.json').write_text(json.dumps(report,indent=2),encoding='utf8')
        del a,b,x,z
    bundle = joblib.load(path)
    assert np.array_equal(bundle['rules'],rules())
    t,x = test()
    if bundle['last'] >= t.date.min():
        raise ValueError('Test data must follow validation')
    test_scores = bundle['model'].decision_function(inputs(x))
    limits = bundle['limits']
    result = {'thresholds':limits, 'overall':evaluate(t,test_scores,limits)}
    development = json.loads((out/'development.json').read_text(encoding='utf8'))
    if 'early_thresholds' in development:
        result['early_policy'] = evaluate(t,test_scores,development['early_thresholds'])
    for yr,ix in t.groupby(t.date.dt.year).indices.items():
        result[str(yr)] = evaluate(t.iloc[ix],test_scores[ix],limits)
    for name,ix in t.groupby(t.date.dt.to_period('Q')).indices.items():
        result[str(name)] = evaluate(t.iloc[ix],test_scores[ix],limits)
    covered = t.observable.to_numpy()
    if covered.any():
        result['rule_inputs_available'] = evaluate(t[covered],test_scores[covered],limits)
    print('test',result['overall'],flush=True)
    (out/'test.json').write_text(json.dumps(result,indent=2),encoding='utf8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--data',type=Path,default=TEMP)
    parser.add_argument('--test-only',action='store_true')
    parser.add_argument('--nvme',nargs=3,type=Path,metavar=('TRAIN','VALID','TEST'))
    args = parser.parse_args()
    lookup = rules()
    if args.nvme:
        loaders = [lambda p=p: windows(nvme(p),lookup) for p in args.nvme]
        dest = ROOT / 'nvme'
    else:
        loaders = [lambda qs=qs: data(qs,lookup,args.data) for qs in (TRAIN,VALID,TEST)]
        dest = ROOT / 'sata'
    run(*loaders,dest,args.test_only)
