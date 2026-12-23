"""NVMe repeated-report experiment. No assumed seven-day horizon."""
from train_ssd import ROOT, TEMP, rules, pd, np, joblib, json, argparse
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedKFold

OUT = ROOT/'transfer'
FEATURES = ['hours','wear','spare','temperature','unsafe','errors','cycles','writes','reads','busy']


def read(tag):
    d = pd.read_csv(TEMP/f'tez-linuxhw{tag}.csv',dtype={'drive':str},parse_dates=['date'])
    for col in FEATURES:
        d[col] = pd.to_numeric(d[col],errors='coerce').astype(float)
    if d.drive.duplicated().any():
        raise ValueError('Ambiguous anonymous key')
    return d


def pairs(a,b):
    # Keep one later report per anonymous disk. Drop possible resets or key collisions.
    later = b[['drive','model','date','failed','hours','errors']].rename(
        columns={k:'later_'+k for k in ['date','failed','hours','errors']})
    d = a.merge(later,on=['drive','model'],validate='one_to_one')
    use = (d.date.lt(d.later_date) & d.failed.eq(0) & d.critical.eq(0)
           & d.hours.le(d.later_hours) & d.errors.le(d.later_errors))
    return d.loc[use].reset_index(drop=True)


def dataset():
    old, latest = read('-old'), read('')
    test = pairs(old,latest)
    first, second = read('-2022'), read('-2023')
    development = pd.concat([pairs(first,second),pairs(second,old)],ignore_index=True)
    # Disjoint physical devices, keeping only first transition for repeat contributors.
    train = development.loc[~development.drive.isin(test.drive)].drop_duplicates('drive')
    assert set(train.drive).isdisjoint(test.drive)
    return train.reset_index(drop=True), test


def inputs(d):
    # No follow-up value, report date, status or critical bit enters the classifier.
    return np.log1p(d[FEATURES].fillna(0).clip(lower=0,upper=1e12))


def labels(d):
    return {'health':d.later_failed.eq(1).to_numpy(),
            'errors':d.later_errors.gt(d.errors).to_numpy()}


def rule(d,lookup):
    mask = d.errors.gt(0).astype(int) + 2*d.wear.between(90,255).astype(int) + 4*d.critical.gt(0).astype(int)
    return lookup[mask.to_numpy()]


def boosted(score,flag):
    return score + np.log(4)*flag


def cutoff(scores,k):
    if k <= 0 or k >= len(scores):
        raise ValueError('No usable calibration budget')
    return float(np.nextafter(np.partition(scores,-k-1)[-k-1],np.inf))


def fit(x,y):
    return LogisticRegression(C=.05,max_iter=500,random_state=37).fit(x,y)


def train_model(d,lookup):
    x = inputs(d)
    fl = rule(d,lookup)
    result = {}
    for name,y in labels(d).items():
        folds = min(5,int(y.sum()))
        if folds < 2:
            continue
        oof = np.zeros(len(d))
        for a,b in StratifiedKFold(folds,shuffle=True,random_state=37).split(x,y):
            oof[b] = fit(x.iloc[a],y[a]).decision_function(x.iloc[b])
        result[name] = dict(model=fit(x,y),ml=cutoff(oof,int(fl.sum())),
                            hybrid=cutoff(boosted(oof,fl),int(fl.sum())))
    if not result:
        raise ValueError('Insufficient positive examples')
    return result


def counts(flag,y):
    return dict(issued=int(flag.sum()),hits=int((flag & y).sum()),missed=int((~flag & y).sum()),
                unmatched=int((flag & ~y).sum()))


def describe(d):
    days = (d.later_date-d.date).dt.days
    return dict(drives=len(d),health=int(d.later_failed.sum()),error_growth=int(d.later_errors.gt(d.errors).sum()),
                days=[int(days.min()),float(days.median()),int(days.max())],
                start=str(d.date.min().date()),last=str(d.later_date.max().date()))


def evaluate(d,lookup,models):
    flags = rule(d,lookup)
    results = {}
    for name,y in labels(d).items():
        r = dict(rule=counts(flags,y))
        if name in models:
            bundle = models[name]
            score = bundle['model'].decision_function(inputs(d))
            r['ml'] = counts(score>=bundle['ml'],y)
            r['hybrid'] = counts((boosted(score,flags)>=bundle['hybrid']) | d.critical.gt(0).to_numpy(),y)
        results[name] = r
    return results


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--test-only',action='store_true')
    args = parser.parse_args()
    OUT.mkdir(exist_ok=True,parents=True)
    train,test = dataset()
    lookup = rules()
    report = dict(training=describe(train),test=describe(test))
    print(report,flush=True)
    if not args.test_only:
        joblib.dump(train_model(train,lookup),OUT/'nvme.joblib',compress=3)
    models = joblib.load(OUT/'nvme.joblib')
    report['metrics'] = evaluate(test,lookup,models)
    future = test[test.date > train.later_date.max()]
    if not future.empty:
        report['future'] = dict(sample=describe(future),metrics=evaluate(future,lookup,models))
    # Exploratory strict-time replay at the May 2023 archive boundary.
    boundary = pd.Timestamp('2023-05-14')
    past = train[train.later_date <= boundary]
    later = test[test.date > boundary]
    assert past.later_date.max() < later.date.min()
    if not args.test_only:
        joblib.dump(train_model(past,lookup),OUT/'nvme_time.joblib',compress=3)
    timed = joblib.load(OUT/'nvme_time.joblib')
    report['time_replay'] = dict(training=describe(past),test=describe(later),
                                 metrics=evaluate(later,lookup,timed))
    clean = test[test.errors.eq(0)]
    report['no_initial_errors'] = dict(sample=describe(clean),metrics=evaluate(clean,lookup,models))
    print(report['metrics'])
    (OUT/'nvme.json').write_text(json.dumps(report,indent=2),encoding='utf8')
