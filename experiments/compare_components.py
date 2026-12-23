"""Validation-selected operating points. The old test periods are reused for paired comparisons."""
import os
os.environ["OMP_NUM_THREADS"]="3"
os.environ["OPENBLAS_NUM_THREADS"]="2"
import json
import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import ExtraTreesClassifier, HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from component_forecast import OUT, ROOT, logs, sensors, weekly, metrics, DAY

DEST=OUT/"v2"
DEST.mkdir(exist_ok=True,parents=True)


def operating(score,y,budget=.005):
    neg=np.sort(score[~y])[::-1]
    best=None
    for rate in sorted({.0001,.0005,.001,.0025,.005,budget, budget/2}):
        t=float(neg[int(len(neg)*rate)])
        hit=int((score[y]>t).sum())
        false=int((score[~y]>t).sum())
        rank=(hit,-false)
        if best is None or rank>best[0]:
            best=rank,t
    return best


def compare(name,frame):
    ts=sorted(frame.cut.unique())
    a,b=(1609459200,1640995200) if name=="gpu_sensors" else (ts[int(.6*len(ts))],ts[int(.8*len(ts))])
    if name.startswith("ram"):
        assert b==1714348800
    for key in list(frame):
        if key.endswith("_week"):
            previous=frame[key[:-5]+"_previous"]
            frame[key+"_relative"]=np.log1p(frame[key])-np.log1p(previous/3)
    seen=frame.seen.to_numpy()
    y=frame.target.to_numpy()
    cut=frame.cut.to_numpy()
    train=(cut<a)&seen
    val=(cut>=a)&(cut<b)&seen
    test=cut>=b
    # Same test devices as v1, extra DIMMs only in training and validation.
    if "original" in frame:
        test &= frame.pop("original").to_numpy()
    x=frame.drop(columns=["cut","target","seen","lead_s"],errors="ignore")
    columns=list(x.columns)
    x=x.fillna(0).to_numpy(dtype=np.float32)
    x=np.sign(x)*np.log1p(abs(x))
    rng=np.random.default_rng(71)
    negatives=np.flatnonzero(train&~y)
    idx=np.r_[rng.choice(negatives,min(len(negatives),120000),replace=False),np.flatnonzero(train&y)]
    models={
        "logistic":make_pipeline(StandardScaler(),LogisticRegression(C=.1,class_weight="balanced",max_iter=500)),
        "extra_trees":ExtraTreesClassifier(n_estimators=48,max_depth=9,min_samples_leaf=12,class_weight="balanced",random_state=71,n_jobs=2),
        "boosting":HistGradientBoostingClassifier(max_iter=45,max_leaf_nodes=6,class_weight="balanced",early_stopping=False,random_state=71)}
    results={}
    winner=None
    balanced=None
    for alg,model in models.items():
        model.fit(x[idx],y[idx])
        v=model.predict_proba(x[val])[:,1]
        rank,t=operating(v,y[val])
        if winner is None or rank>winner[0]:
            winner=rank,alg,t
        pred=model.predict_proba(x[test])[:,1]
        rank5,t5=operating(v,y[val],.05)
        if balanced is None or rank5>balanced[0]:
            balanced=rank5,alg,t5
        results[alg]=dict(threshold=t,validation=metrics(y[val],v>t),
                          threshold5=t5, validation5=metrics(y[val],v>t5),
                          test5=metrics(y[test],(pred>t5)&seen[test]),
                          test=metrics(y[test],(pred>t)&seen[test]))
    rank,alg,t=winner
    joblib.dump(dict(model=models[alg],threshold=t,features=columns,transform="signed_log1p"),
                DEST/(name+".joblib"),compress=3)
    joblib.dump(dict(model=models[balanced[1]],threshold=balanced[2],features=columns,transform="signed_log1p"),
                DEST/(name+"_balanced.joblib"),compress=3)
    r=dict(selected=alg,selected5=balanced[1],models=results,train_events=int(y[idx].sum()),test_start=int(b))
    (DEST/(name+".json")).write_text(json.dumps(r,indent=2))
    print(name,alg,results[alg]["test"],flush=True)


if __name__=="__main__":
    compare("cpu_cache",logs(True))
    compare("gpu_logs",logs(False))
    compare("gpu_sensors",sensors(True))
    r=np.load(ROOT/"tez-smartmem-25000.npz")
    parts=[]
    for sl,old in [(slice(15000),True),(slice(15000,None),False)]:
        f=weekly({"total":r["counts"][sl]},r["alarms"][sl],1704067200)
        f["original"]=old
        parts.append(f)
    compare("ram",pd.concat(parts,ignore_index=True))
