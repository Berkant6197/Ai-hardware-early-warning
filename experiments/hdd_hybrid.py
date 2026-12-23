"""Additional comparison to the original HDD benchmark at a lower alert budget."""
import train_drive_model as hdd
import numpy as np
from train_ssd import ROOT, TEMP, calibrate, combined
from scipy.special import logit
import json
import joblib


def policy(frame):
    frame['urgent'] = frame.rule & (frame.d1_s197.gt(0) | frame.d1_s198.gt(0))
    return frame


def evaluate(frame, score, limits):
    rule = frame.rule.to_numpy()
    hybrid = combined(frame, score) >= limits['hybrid']
    assert np.all(hybrid[frame.urgent])
    return dict(rule=hdd.metrics(frame, rule), ml=hdd.metrics(frame, score >= limits['ml']),
                hybrid=hdd.metrics(frame, hybrid))


if __name__ == '__main__':
    path = hdd.OUT / 'hdd_2013.joblib'
    model = joblib.load(path)
    train = policy(hdd.load(TEMP / 'tez-backblaze-2013.npz'))
    oof = np.empty(len(train))
    for a,b in hdd.GroupKFold(n_splits=5).split(train,groups=train.drive):
        oof[b] = logit(hdd.score(hdd.fit(train.iloc[a]), train.iloc[b]))
    limits = calibrate(train,oof)
    seen = set(train.drive)
    del train
    future = policy(hdd.load(TEMP / 'tez-backblaze-2014.npz'))
    new = ~future.drive.isin(seen).to_numpy()
    score = logit(hdd.score(model,future))
    result = dict(thresholds=limits, all=evaluate(future,score,limits),
                  new_drives=evaluate(future[new],score[new],limits))
    ROOT.mkdir(exist_ok=True,parents=True)
    (ROOT / 'hdd_comparison.json').write_text(json.dumps(result,indent=2),encoding='utf8')
    print(result)
