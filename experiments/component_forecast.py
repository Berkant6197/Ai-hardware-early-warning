"""Offline, forward-only evaluation. No PC telemetry or online inference."""
import os
os.environ.setdefault("OMP_NUM_THREADS","3")
import json
from pathlib import Path
import tempfile

import duckdb
import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import average_precision_score

ROOT = Path(tempfile.gettempdir())
OUT = Path(__file__).parent/"results"/"components"
DAY = 86400


def weekly(signals, alarms, origin):
    n, days = next(iter(signals.values())).shape
    rows = []
    for cut in range(7, days-6, 7):
        features = {}
        for name, values in signals.items():
            history = values[:,max(0,cut-28):cut]
            features[name+"_yesterday"] = history[:,-1]
            features[name+"_week"] = history[:,-7:].sum(axis=1)
            features[name+"_previous"] = history[:,:-7].sum(axis=1)
            features[name+"_days"] = (history>0).sum(axis=1)
            features[name+"_peak"] = history.max(axis=1)
        # Count missed cold starts in recall even if no prior log existed.
        eligible = features["total_days"]>0
        target = (alarms>=cut)&(alarms<cut+7)
        keep = (alarms>=cut)&(eligible|target)
        frame = pd.DataFrame({k:v[keep] for k,v in features.items()})
        frame["seen"] = eligible[keep]
        frame["target"] = target[keep]
        frame["cut"] = origin + cut*DAY
        rows.append(frame)
    return pd.concat(rows, ignore_index=True)


def logs(cpu):
    if cpu:
        source = ROOT/"tez-bgl-*.parquet"
        sql = """select node as device, timestamp::bigint // 86400 as d,
                 count(*) as total,
                 countif(content ilike '%cache%parity%correct%') as parity,
                 countif(content ilike '%cache%') as cache_events,
                 countif(level in ('WARN','ERROR','FATAL')) as severe,
                 countif(label='KERNMC' and level='FATAL' and
                   regexp_matches(content,'(?i)^machine check interrupt.*L[23] ')) as fault
                 from read_parquet(?) where starts_with(node,'R') group by 1,2"""
    else:
        source = ROOT/"tez-xid.parquet"
        sql = """select hostname||':'||card as device,
                 epoch(ts::timestamptz)::bigint // 86400 as d, count(*) as total,
                 countif(xid in (63,64,92)) as memory_events,
                 countif(xid=31) as page_fault, countif(xid=13) as graphics,
                 countif(xid=48) as fault from read_parquet(?)
                 where card between 0 and 5 and regexp_full_match(hostname,'[a-h][0-9]{2}n[0-9]{2}')
                 group by 1,2"""
    df = duckdb.execute(sql,[str(source)]).df()
    if not cpu:
        # A 45-day gap follows 6 August. Two isolated September days
        # cannot establish negative outcomes for the missing weeks.
        df = df[df.d < 19210]
    idx, names = pd.factorize(df.device)
    origin = int(df.d.min())
    days = (df.d-origin).to_numpy(dtype=int)
    shape = len(names),int(days.max())+1
    signals = {}
    for col in df.columns[2:-1]:
        signals[col] = np.zeros(shape,dtype=np.int32)
        signals[col][idx,days] = df[col]
    alarms = np.full(len(names),shape[1]+1)
    fault = df.fault.to_numpy()>0
    np.minimum.at(alarms,idx[fault],days[fault])
    return weekly(signals, alarms, origin*DAY)


def sensors(personal=False):
    windows = pd.concat([pd.read_parquet(p).reset_index()
                         for p in sorted((ROOT/"tez-summit-windows").glob("*.parquet"))],
                        ignore_index=True)
    events = duckdb.execute("""select hostname as host, card,
                            epoch(ts::timestamptz)::bigint as t
                            from read_parquet(?) where xid=48""",
                            [str(ROOT/"tez-xid.parquet")]).df()
    data = windows.drop_duplicates(["host","card","cut"]).copy()
    if personal:
        data = data.sort_values("cut")
        for key in ["power_mean","core_mean","mem_mean"]:
            prior = data.groupby(["host","card"])[key].transform(
                lambda x: x.shift().expanding().mean())
            data[key+"_change"] = (data[key]-prior).fillna(0)
    data["target"] = False
    data["seen"] = True
    missing = []
    data["lead_s"] = np.nan
    for cut, group in data.groupby("cut"):
        current = events[(events.t>=cut)&(events.t<cut+3600)]
        keys = group.set_index(["host","card"]).index
        times = current.groupby(["host","card"]).t.min()
        data.loc[group.index,"target"] = keys.isin(times.index)
        data.loc[group.index,"lead_s"] = times.reindex(keys).to_numpy()-cut
        for host, card in times.index.difference(keys):
            if card in group.card.values:
                missing.append(dict(cut=cut,seen=False,target=True))
    return pd.concat([data.drop(columns=["host","card"]),pd.DataFrame(missing)],
                     ignore_index=True)


def metrics(y, pred):
    hit = int(sum(y & pred))
    false = int(sum(~y & pred))
    return dict(events=int(sum(y)), caught=hit, missed=int(sum(y))-hit,
                false_alerts=false, negatives=int(sum(~y)),
                recall=hit/int(sum(y)) if sum(y) else None,
                precision=hit/(hit+false) if hit+false else None,
                fpr=false/int(sum(~y)))


def threshold(scores, y):
    # Strict > excludes ties at the boundary.
    negatives = np.sort(scores[~y])[::-1]
    return float(negatives[int(.05*len(negatives))])


def evaluate(name, df):
    times = sorted(df.cut.unique())
    if name == "gpu_sensors":
        a,b = 1609459200,1640995200
    else:
        a,b = times[int(.6*len(times))],times[int(.8*len(times))]
    train = (df.cut<a)&df.seen
    val = (df.cut>=a)&(df.cut<b)&df.seen
    test = df.cut>=b
    assert df.cut[train].max() + (3600 if name=="gpu_sensors" else 7*DAY) <= a
    assert df.cut[val].max() + (3600 if name=="gpu_sensors" else 7*DAY) <= b
    X = df.drop(columns=["cut","target","seen","lead_s"],errors="ignore")
    y = df.target.to_numpy()
    model = HistGradientBoostingClassifier(max_iter=50,max_leaf_nodes=6,
                learning_rate=.06,l2_regularization=3,class_weight="balanced",
                early_stopping=False,random_state=71)
    model.fit(X[train],y[train])
    score = model.predict_proba(X)[:,1]
    limit = threshold(score[val],y[val])
    pred = (score>limit)&df.seen.to_numpy()
    simple = X["core_mean" if name=="gpu_sensors" else "total_week"].to_numpy()
    base = (simple>threshold(simple[val],y[val]))&df.seen.to_numpy()
    result = dict(start=str(pd.Timestamp(int(b),unit="s")),
                  end_exclusive=str(pd.Timestamp(int(max(times))+
                                    (3600 if name=="gpu_sensors" else 7*DAY),unit="s")),
                  train_events=int(sum(y[train])), val_events=int(sum(y[val])),
                  test_windows=int(df.cut[test].nunique()),
                  no_history=int(sum(y[test]&~df.seen[test])),
                  validation=metrics(y[val],pred[val]), baseline=metrics(y[test],base[test]),
                  test=metrics(y[test],pred[test]), threshold=limit,
                  ap_seen=float(average_precision_score(y[test&df.seen],score[test&df.seen]))
                  if y[test&df.seen].any() else None)
    if "lead_s" in df:
        result["caught_lead_seconds"] = df.loc[test & pred & df.target,"lead_s"].tolist()
    joblib.dump(dict(model=model,threshold=limit,features=list(X.columns),
                     comparison=">",test_start=int(b)), OUT/(name+".joblib"),compress=3)
    print(name, result, flush=True)
    return result


def main():
    OUT.mkdir(parents=True,exist_ok=True)
    results = {}
    for name,cpu in [("cpu_cache",True),("gpu_logs",False)]:
        results[name] = evaluate(name,logs(cpu))
    results["gpu_sensors"] = evaluate("gpu_sensors",sensors())
    ram = np.load(ROOT/"tez-smartmem-days.npz")
    results["ram"] = evaluate("ram",weekly({"total":ram["counts"]},ram["alarms"],1704067200))
    (OUT/"metrics.json").write_text(json.dumps(results,indent=2),encoding="utf-8")


if __name__ == "__main__":
    main()
