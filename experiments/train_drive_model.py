"""HDD SMART benchmark. Fit on 2013 only. No labels are consulted to set an alert budget."""
import os
os.environ.setdefault('OMP_NUM_THREADS', '4')
os.environ.setdefault('OPENBLAS_NUM_THREADS', '1')
from pathlib import Path
import argparse
import json
import tempfile
import numpy as np
import pandas as pd
import sklearn
import joblib
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import average_precision_score, roc_auc_score
from sklearn.model_selection import GroupKFold

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'results' / 'hdd_ml'
FIELDS = [f'{prefix}s{n}' for prefix in ('', 'd1_', 'd7_') for n in (1, 5, 9, 194, 197, 198)]


def load(path):
    with np.load(path, allow_pickle=False) as data:
        frame = pd.DataFrame({name: data[name] for name in data.files})
    assert not frame.duplicated(['drive', 'date']).any()
    assert frame.lead.dropna().between(0, 7).all()
    return frame


def features(frame, models):
    # Never use the physical drive ID, file position, failure flag or calendar date.
    x = frame[FIELDS].astype('float32').copy()
    x['model_code'] = frame.model.map(models).astype('float32')
    for n in (5, 197, 198):
        x[f'positive_{n}'] = (frame[f's{n}'] > 0).astype('float32')
    return x


def fit(frame):
    train = frame[frame.lead.notna()]
    models = {name: i for i, name in enumerate(sorted(train.model.unique()))}
    model = HistGradientBoostingClassifier(
        max_iter=85, learning_rate=0.07, max_leaf_nodes=10,
        min_samples_leaf=90, l2_regularization=3.0, early_stopping=False,
        categorical_features=['model_code'], random_state=42)
    model.fit(features(train, models), (train.lead > 0).astype(int))
    return {'model': model, 'models': models, 'features': FIELDS,
            'sklearn': sklearn.__version__, 'training_year': 2013}


def score(bundle, frame):
    return bundle['model'].predict_proba(features(frame, bundle['models']))[:, 1]


def budget(frame, scores):
    # At issuance time the old rule determines the number of alerts, not the labels.
    # Include drives later lost to follow-up. Randomly break ties with a fixed seed.
    decisions = np.zeros(len(frame), dtype=bool)
    tie = np.random.default_rng(73).random(len(frame))
    for ids in frame.groupby('date').indices.values():
        k = int(frame.rule.to_numpy()[ids].sum())
        order = np.lexsort((tie[ids], -scores[ids]))
        decisions[ids[order[:k]]] = True
    assert decisions.sum() == frame.rule.sum()
    return decisions


def metrics(frame, flag):
    pos = frame.lead.to_numpy() > 0
    neg = frame.lead.to_numpy() == 0
    tp, fp = int(np.sum(flag & pos)), int(np.sum(flag & neg))
    fn, tn = int(pos.sum())-tp, int(neg.sum())-fp
    lead_days = np.bincount(frame.lead.to_numpy()[flag & pos].astype(int), minlength=8)[1:]
    return dict(tp=tp, fp=fp, fn=fn, tn=tn, issued=int(flag.sum()),
                hits_by_day_1_to_7=lead_days.tolist(),
                unknown=int(flag.sum())-tp-fp, recall=tp/max(1,tp+fn),
                precision=tp/max(1,tp+fp), fpr=fp/max(1,fp+tn))


def compare(frame, scores, fixed=None):
    known = frame.lead.notna().to_numpy()
    y = frame.lead.to_numpy() > 0
    rule = frame.rule.to_numpy()
    pred = budget(frame, scores)
    diff = pred[y].astype(int) - rule[y].astype(int)
    result = dict(rows=len(frame), drives=int(frame.drive.nunique()), eligible=int(known.sum()),
                  failures=int(y.sum()), rule=metrics(frame, rule), ml=metrics(frame, pred),
                  gained=int((diff > 0).sum()), lost=int((diff < 0).sum()),
                  roc_auc=roc_auc_score(y[known], scores[known]),
                  average_precision=average_precision_score(y[known], scores[known]))
    # Paired bootstrap over failed drives, using one cluster per physical drive.
    grouped = pd.DataFrame({'drive': frame.drive.to_numpy()[y], 'diff': diff}).groupby('drive').agg(['sum','size'])
    ix = np.random.default_rng(42).integers(0, len(grouped), size=(2000, len(grouped)), dtype=np.int32)
    values = grouped.to_numpy()
    gains = values[:,0][ix].sum(axis=1) / values[:,1][ix].sum(axis=1)
    result['recall_gain_95pct'] = np.quantile(gains, [.025, .975]).tolist()
    if fixed is not None:
        result['fixed_threshold'] = metrics(frame, scores >= fixed)
    return result


def train(frame):
    oof = np.full(len(frame), np.nan)
    for i, (a,b) in enumerate(GroupKFold(n_splits=5).split(frame, groups=frame.drive)):
        left, right = frame.iloc[a], frame.iloc[b]
        assert set(left.drive).isdisjoint(right.drive)
        oof[b] = score(fit(left), right)
        print('fold', i+1, 'held-out drives:', right.drive.nunique(), flush=True)
    assert np.isfinite(oof).all()
    results = compare(frame, oof)
    assert (results['rule']['tp'], results['rule']['fn'], results['rule']['fp'], results['rule']['tn']) == (237,438,16997,653745)
    print('2013 out of fold', json.dumps(results), flush=True)
    bundle = fit(frame)
    bundle['threshold'] = float(np.quantile(oof, 1-frame.rule.mean(), method='higher'))
    joblib.dump(bundle, OUT / 'hdd_2013.joblib', compress=3)
    (OUT / '2013.json').write_text(json.dumps(results, indent=2), encoding='utf-8')
    return bundle


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--data', type=Path, default=Path(tempfile.gettempdir()))
    parser.add_argument('--test-only', action='store_true', help='Use only your own locally trained model file')
    parser.add_argument('--train-only', action='store_true')
    args = parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    historical = load(args.data / 'tez-backblaze-2013.npz')
    assert historical.date.max() < '2013-12-25'
    bundle = joblib.load(OUT / 'hdd_2013.joblib') if args.test_only else train(historical)
    if args.train_only:
        return
    training_drives = set(historical.drive)
    del historical
    future = load(args.data / 'tez-backblaze-2014.npz')
    assert future.date.min() >= '2014-01-01'
    scores = score(bundle, future)
    new = ~future.drive.isin(training_drives).to_numpy()
    results = {'threshold': bundle['threshold'], 'all': compare(future, scores, bundle['threshold']),
               'new_drives': compare(future[new], scores[new], bundle['threshold'])}
    print('2014', json.dumps(results), flush=True)
    (OUT / '2014.json').write_text(json.dumps(results, indent=2), encoding='utf-8')


if __name__ == '__main__':
    main()
