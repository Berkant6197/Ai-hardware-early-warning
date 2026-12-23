"""Temporal replay, selected on validation only. Outcome is a sensor event, not failure."""
import os
os.environ["OMP_NUM_THREADS"]="2"
os.environ["OPENBLAS_NUM_THREADS"]="2"
import json
from pathlib import Path
import joblib
import numpy as np
import pandas as pd
from sklearn.pipeline import make_pipeline
from sklearn.impute import SimpleImputer
from sklearn.preprocessing import StandardScaler
from sklearn.linear_model import LogisticRegression
from sklearn.ensemble import HistGradientBoostingClassifier
from pc_archive import ROOT

OUT=Path(__file__).parent/"results"/"pc_events"
THRESHOLDS={"ct":85,"gt":80,"ram":90}


def session(frame):
    # Ten-second bins are left-labelled. The decision is made at the end of bin 5.
    data=frame.drop(columns=["device","source"]).copy()
    data.loc[data.gw>400,"gw"]=np.nan
    data.loc[data.w>300,"w"]=np.nan
    data.loc[data.gc>5000,"gc"]=np.nan
    data.loc[data.gc<1,"gc"]=np.nan
    n=len(data)
    idx=np.flatnonzero((data.index.second==50)&(np.arange(n)>=5)&(np.arange(n)+7<n))
    idx=idx[(data.index[idx+7]-data.index[idx-5])==pd.Timedelta(seconds=120)]
    arr=data.to_numpy()
    before=arr[idx[:,None]+np.arange(-5,1)]
    after=arr[idx[:,None]+np.arange(2,8)]
    # Only the six complete bins up to the origin enter any model.
    X=np.hstack([before[:,-1],before.mean(1),before.std(1),
                 before[:,-1]-before[:,0],before.max(1)-before.min(1)])
    targets={}
    for key,level in THRESHOLDS.items():
        j=data.columns.get_loc(key)
        p,q=before[:,:,j],after[:,:,j]
        valid=(p<level).all(1)&np.isfinite(q).all(1)
        targets[key]=valid,q>=level,p.max(1)
    for clock,load,minimum in [("cc","load",50),("gc","gl",70)]:
        j,k=data.columns.get_loc(clock),data.columns.get_loc(load)
        p,q=before[:,:,j],after[:,:,j]
        l,m=before[:,:,k],after[:,:,k]
        ref=np.median(p,axis=1)
        valid=(l>=minimum).all(1)&(ref>=500)&(p>=ref[:,None]*.8).all(1)
        valid &= np.isfinite(q+m).all(1)
        hit=(q<=.8*ref[:,None])&(m>=minimum)&(abs(m-np.median(l,axis=1)[:,None])<=10)
        targets[clock]=valid,hit,1-p[:,-1]/np.maximum(ref,1)
    # A low tachometer reading can also be a sensor dropout.
    j,k=data.columns.get_loc("rpm"),data.columns.get_loc("ctrl")
    p,q=before[:,:,j],after[:,:,j]
    l,m=before[:,:,k],after[:,:,k]
    valid=(l>=50).all(1)&(p>=500).all(1)&np.isfinite(q+m).all(1)
    targets["fan"]=valid,(q<300)&(m>=50),-p[:,-1]
    for key,(valid,hit,base) in targets.items():
        yield key,X[valid],hit.any(1)[valid],base[valid],(10+10*hit.argmax(1))[valid]


def operating(y,s):
    neg=np.sort(s[~y])[::-1]
    t=neg[int(.01*len(neg))]
    # Highest threshold preserving recall at the budget (ties excluded).
    pos=s[y&(s>t)]
    if len(pos):
        t=np.nextafter(pos.min(),-np.inf)
    return float(t)


def max_hits_at_budget(y,score,budget):
    """Retrospective ranking only. Never export this threshold for live use."""
    negatives=np.sort(score[~y])[::-1]
    if budget>=len(negatives):
        return int(y.sum())
    return int((score[y]>negatives[budget]).sum())


def stats(y,pred,lead):
    n=int(y.sum())
    tp=int((pred&y).sum())
    return dict(events=n,hits=tp,recall=tp/n if n else None,
                false=int((pred&~y).sum()),negatives=int((~y).sum()),
                alerts_30s_or_more=int((pred&y&(lead>=30)).sum()))


def run(key,items):
    X,y,b,lead,split,device=[np.concatenate(v) for v in zip(*items)]
    tr,va,te=[split==i for i in range(3)]
    out=dict(positive_counts=[int(y[m].sum()) for m in [tr,va,te]],
             observations=[int(m.sum()) for m in [tr,va,te]])
    if min(out["positive_counts"])<1 or y[tr].sum()<5 or (~y[va]).sum()<10:
        return out
    baseline=operating(y[va],b[va])
    old=b[te]>baseline
    out["baseline"]=stats(y[te],old,lead[te])
    out["baseline_limit"]=baseline
    models={
        "logit":make_pipeline(SimpleImputer(strategy="median",keep_empty_features=True),
            StandardScaler(),LogisticRegression(class_weight="balanced",C=.05,max_iter=600)),
        "trees":HistGradientBoostingClassifier(max_iter=70,max_leaf_nodes=6,learning_rate=.07,
            class_weight="balanced",early_stopping=False,random_state=75,l2_regularization=4)}
    best=None
    for name,m in models.items():
        m.fit(X[tr],y[tr])
        v=m.predict_proba(X[va])[:,1]
        t=operating(y[va],v)
        quality=stats(y[va],v>t,lead[va])
        rank=(quality["hits"],-quality["false"])
        if best is None or rank>best[0]:
            best=rank,name,t,quality
    _,name,t,validation=best
    score=models[name].predict_proba(X[te])[:,1]
    pred=score>t
    out["ranking_ceiling_at_baseline_false"]=max_hits_at_budget(y[te],score,out["baseline"]["false"])
    out.update(model=name,threshold=t,validation=validation,test=stats(y[te],pred,lead[te]))
    out["by_device"]={}
    for d in np.unique(device[te]):
        mask=device[te]==d
        out["by_device"][str(d)]=stats(y[te][mask],pred[mask],lead[te][mask])
    joblib.dump(dict(model=models[name],threshold=t,target=key),OUT/(key+".joblib"),compress=3)
    return out


def collect(df):
    samples={}
    for device,d in df.groupby("device"):
        files=sorted(d.source.unique())
        for i,f in enumerate(files):
            part=int(i>=int(.6*len(files)))+int(i>=int(.8*len(files)))
            for key,x,y,b,l in session(d[d.source==f]):
                samples.setdefault(key,[]).append((x,y,b,l,np.full(len(y),part),np.full(len(y),device)))
    return samples


def main():
    OUT.mkdir(exist_ok=True,parents=True)
    df=pd.read_parquet(ROOT/"sessions.parquet")
    report={k:run(k,v) for k,v in collect(df).items()}
    (OUT/"metrics.json").write_text(json.dumps(report,indent=2))
    for key,r in report.items():
        print(key,r["positive_counts"],r.get("baseline"),r.get("test"))


if __name__=="__main__":
    main()
