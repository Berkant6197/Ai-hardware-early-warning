"""Open-source SSD experiment. Alibaba snapshots provide only an auxiliary feature."""
from train_ssd import (TEMP, ROOT, rules, data, fit, inputs, calibrate, evaluate, combined, metric,
                       pd, np, joblib, json, argparse)
from zipfile import ZipFile
from sklearn.ensemble import HistGradientBoostingClassifier

OUT = ROOT / 'transfer'
COUNTERS = [5, 184, 187, 197, 199]
PERIODS = [['Q3_2022','Q4_2022'], ['Q1_2023'], ['Q2_2023','Q3_2023']]


def indicators(x):
    # Ignore absolute vendor-specific magnitudes. Missing is not evidence of an error.
    return x[[f's{i}' for i in COUNTERS]].gt(0).astype('float32')


def auxiliary():
    cols = ['model','disk_id'] + [f'r_{i}' for i in COUNTERS]
    with ZipFile(TEMP/'tez-ssd_failure_tag.zip') as archive:
        cases = pd.read_csv(archive.open('ssd_failure_tag.csv'),usecols=cols+['failure'])
    assert cases.failure.eq(1).all()
    snapshot = pd.read_csv(TEMP/'tez-smart_log_20191231.zip',usecols=cols)
    keys = ['model','disk_id']
    if cases.duplicated(keys).any() or snapshot.duplicated(keys).any():
        raise ValueError('Ambiguous identity')
    reference = snapshot.merge(cases[keys],how='left',indicator=True,on=keys)
    reference = reference.loc[reference._merge.eq('left_only'),cols].assign(failure=0)
    raw = pd.concat([cases,reference],ignore_index=True)
    raw = raw.dropna(subset=cols[2:],how='all').copy()
    # Give each vendor model and class equal weight. No IDs or metadata in the features.
    sizes = raw.groupby(['model','failure']).failure.transform('size')
    w = 1/sizes
    x = indicators(raw.rename(columns={f'r_{i}':f's{i}' for i in COUNTERS}))
    learner = HistGradientBoostingClassifier(max_iter=50,max_leaf_nodes=6,min_samples_leaf=50,
        early_stopping=False,random_state=21)
    learner.fit(x,raw.failure,sample_weight=w/w.mean())
    summary = dict(tickets=len(cases),snapshot=len(snapshot),overlap=len(snapshot)-len(reference),
                   cases=int(raw.failure.sum()),reference=int(raw.failure.eq(0).sum()))
    return learner, summary


def features(x,aux):
    z = inputs(x)
    if aux is not None:
        # Residual relative to the no-evidence case, not a failure probability.
        empty = pd.DataFrame([[0.]*len(COUNTERS)],columns=aux.feature_names_in_)
        z['case_signal'] = aux.decision_function(indicators(x)) - aux.decision_function(empty)[0]
    return z


def train(lookup):
    aux, summary = auxiliary()
    models = {}
    report = {'alibaba':summary}
    a,x = data(PERIODS[0],lookup,TEMP)
    b,v = data(PERIODS[1],lookup,TEMP)
    if a.date.max() >= b.date.min():
        raise ValueError('Training overlaps validation')
    ok = a.lead.notna()
    report['training'] = dict(known=int(ok.sum()),failures=a.loc[a.lead.gt(0),'drive'].nunique())
    for name, source in [('local',None),('transfer',aux)]:
        model = fit(features(x[ok],source),a.lead[ok].gt(0))
        scores = model.decision_function(features(v,source))
        limits = calibrate(b,scores)
        models[name] = (model,limits)
        report[name] = evaluate(b,scores,limits)
    joblib.dump(dict(aux=aux,models=models,through=b.date.max(),lookup=lookup),OUT/'sata.joblib',compress=3)
    (OUT/'development.json').write_text(json.dumps(report,indent=2),encoding='utf8')


def fleet_flags(t, scores, fraction):
    # Exploratory fleet comparison only. Rank before outcomes are known.
    flags = t.urgent.to_numpy().copy()
    rng = np.random.default_rng(29)
    priority = combined(t,scores)
    for ix in t.groupby('date').indices.values():
        k = int(t.rule.to_numpy()[ix].sum()*fraction)
        order = np.lexsort((rng.random(len(ix)), -priority[ix]))
        flags[ix[order[:k]]] = True
    return flags


def test(lookup):
    bundle = joblib.load(OUT/'sata.joblib')
    assert np.array_equal(bundle['lookup'],lookup)
    t,x = data(PERIODS[2],lookup,TEMP)
    if t.date.min() <= bundle['through']:
        raise ValueError('Test overlaps validation')
    result = {}
    for name,(model,limits) in bundle['models'].items():
        scores = model.decision_function(features(x,bundle['aux'] if name=='transfer' else None))
        result[name] = {'limits':limits,'overall':evaluate(t,scores,limits)}
        for fraction in [0.5,1.0]:
            flags = fleet_flags(t,scores,fraction)
            result[name][f'fleet_{fraction}'] = metric(t,flags)
        for q,ix in t.groupby(t.date.dt.to_period('Q')).indices.items():
            result[name][str(q)] = evaluate(t.iloc[ix],scores[ix],limits)
        obs = t.observable.to_numpy()
        result[name]['observable'] = evaluate(t[obs],scores[obs],limits)
    (OUT/'test.json').write_text(json.dumps(result,indent=2),encoding='utf8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--test-only',action='store_true')
    args = parser.parse_args()
    OUT.mkdir(parents=True,exist_ok=True)
    lookup = rules()
    if not args.test_only:
        train(lookup)
    test(lookup)
