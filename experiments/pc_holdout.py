"""Frozen test of new days. No training or threshold adjustment on extra days."""
from pc_warning_test import ROOT,OUT,collect,stats,max_hits_at_budget,np,pd,json,joblib


def evaluate():
    df=pd.read_parquet(ROOT/"extra"/"sessions.parquet")
    original=pd.read_parquet(ROOT/"sessions.parquet")
    assert not set(original.source)&set(df.source)
    for device,d in original.groupby("device"):
        files=sorted(d.source.unique())
        cutoff=d.loc[d.source.isin(files[:int(.8*len(files))])].index.max()
        assert df[df.device==device].index.min()>cutoff,(device,cutoff)
    first=json.loads((OUT/"metrics.json").read_text())
    results={}
    for key,items in collect(df).items():
        x,y,b,lead,_,dev=[np.concatenate(v) for v in zip(*items)]
        result=dict(events=int(y.sum()),windows=len(y))
        if "model" in first[key] and len(y):
            frozen=joblib.load(OUT/(key+".joblib"))
            score=frozen["model"].predict_proba(x)[:,1]
            pred=score>frozen["threshold"]
            rule=b>first[key]["baseline_limit"]
            base=stats(y,rule,lead)
            result.update(baseline=base,test=stats(y,pred,lead),
                ranking_ceiling_at_baseline_false=max_hits_at_budget(y,score,base["false"]),
                devices={str(d):stats(y[dev==d],pred[dev==d],lead[dev==d]) for d in np.unique(dev)})
        results[key]=result
        print(key,result.get("baseline"),result.get("test"),result["events"])
    (OUT/"extra.json").write_text(json.dumps(results,indent=2))


if __name__=="__main__":
    evaluate()
