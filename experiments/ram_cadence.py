"""Paired weekly vs daily scoring, one notification per DIMM per calendar week."""
import os
os.environ["OMP_NUM_THREADS"] = "2"
os.environ["OPENBLAS_NUM_THREADS"] = "2"
import json
import joblib
import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.ensemble import ExtraTreesClassifier
from component_forecast import ROOT, OUT


def features(x, day):
    h=x[:, max(day-28,0):day]
    recent=h[:,-7:]
    week=recent.sum(1)
    prior=h[:,:-7].sum(1)
    old=np.column_stack([h[:,-1],week,prior,(h>0).sum(1),h.max(1)])
    last=np.argmax(h[:,::-1]>0,axis=1)
    new=np.column_stack([old,last,(recent>0).sum(1),recent[:,-3:].sum(1),
                         (h[:,-1]+1)/(1+week-h[:,-1]),(week+1)/(1+prior/3)])
    return old,np.log1p(new)


def train(x,a):
    xs,ys=[],[]
    # Only the first 15k devices. The last training target ends before day 91.
    for day in range(7,91):
        old,new=features(x,day)
        eligible=(old[:,3]>0)&(a>=day)
        xs.append(new[eligible])
        ys.append(a[eligible]==day)
    X,y=np.vstack(xs),np.concatenate(ys)
    return [make_pipeline(StandardScaler(),LogisticRegression(C=.1,class_weight="balanced")).fit(X,y),
            ExtraTreesClassifier(n_estimators=48,max_depth=9,min_samples_leaf=20,
                class_weight="balanced",random_state=71,n_jobs=2).fit(X,y)]


def replay(x,a,start,models,base):
    weeks=[]
    for monday in range(start,start+28,7):
        scores=np.full((len(x),7,4),-np.inf)
        for j in range(7):
            day=monday+j
            old,new=features(x,day)
            eligible=(old[:,3]>0)&(a>=day)
            if j==0:
                original=pd.DataFrame(old[eligible],columns=base["features"])
                scores[eligible,j,0]=base["model"].predict_proba(original)[:,1]
            scores[eligible,j,1]=old[eligible,0]
            for k,model in enumerate(models,2):
                scores[eligible,j,k]=model.predict_proba(new[eligible])[:,1]
        valid=a>=monday
        weeks.append((scores[valid],a[valid]-monday))
    return np.concatenate([w[0] for w in weeks]),np.concatenate([w[1] for w in weeks])


def measure(scores,delta,k,threshold):
    hits=scores[:,:,k]>threshold
    fired=hits.any(1)
    target=delta<7
    lead=delta[fired&target]-hits.argmax(1)[fired&target]
    assert np.all(lead>=0)
    return dict(caught=len(lead),events=int(target.sum()),false=int((fired&~target).sum()),
                at_least_24h=int((lead>=1).sum()),
                no_recent_logs=int((~np.isfinite(scores[:,:,k]).any(1)&target).sum()))


def main():
    r=np.load(ROOT/"tez-smartmem-25000.npz")
    x,a=r["counts"],r["alarms"]
    base=joblib.load(OUT/"ram.joblib")
    models=train(x[:15000],a[:15000])
    val,delta=replay(x[:15000],a[:15000],91,models,base)
    limits=[base["threshold"]]
    budget=measure(val,delta,0,limits[0])["false"]
    # Match the original validation count, with a 10% buffer against drift.
    for k in range(1,4):
        neg=val[delta>=7,:,k].max(1)
        limits.append(float(np.sort(neg)[::-1][int(.9*budget)]))
    names=["weekly","daily_count","daily_logistic","daily_trees"]
    def results(s,d):
        return {name:measure(s,d,k,limits[k]) for k,name in enumerate(names)}
    validation=results(val,delta)
    selected=max(names[1:],key=lambda n:(validation[n]["caught"],-validation[n]["false"]))
    report=dict(validation=validation,selected=selected,limits=limits)
    for label,sl in [("original",slice(15000)),("held_out",slice(15000,None))]:
        report[label]=results(*replay(x[sl],a[sl],119,models,base))
    assert report["original"]["weekly"]["false"]==1119
    print(report)
    (OUT/"ram_cadence.json").write_text(json.dumps(report,indent=2))


if __name__=="__main__":
    main()
