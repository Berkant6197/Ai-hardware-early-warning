"""Post-hoc stricter calibration. Never choose a threshold on the reported test rows."""
from pc_warning_test import (np,pd,joblib,json,ROOT,OUT,stats,collect)
from pc_game_test import samples,capture


def calibrate(scores,y,baseline,original):
    # Validation false count cannot exceed the validation rule. Guard for drift.
    neg=np.sort(scores[~y])[::-1]
    budget=int(.75*(baseline&~y).sum())
    return max(original,float(neg[budget]))


def compare(key,report,sets):
    m=joblib.load(OUT/(key+".joblib"))
    def split(items,part):
        x,y,b,l,s,_=[np.concatenate(v) for v in zip(*items)]
        mask=s==part if part is not None else np.ones(len(y),bool)
        return m["model"].predict_proba(x[mask])[:,1],y[mask],b[mask]>report["baseline_limit"],l[mask]
    scores,y,b,_=split(sets[0],1)
    t=calibrate(scores,y,b,report["threshold"])
    out=dict(threshold=t)
    for i,items in enumerate(sets):
        s,y,b,l=split(items,2 if i==0 else None)
        out["first" if i==0 else "extra"]=dict(rule=stats(y,b,l),conservative=stats(y,s>t,l))
    return out


if __name__=="__main__":
    sets=[collect(pd.read_parquet(path/"sessions.parquet")) for path in [ROOT,ROOT/"extra"]]
    first=json.loads((OUT/"metrics.json").read_text())
    data={k:compare(k,v,[s[k] for s in sets]) for k,v in first.items() if "model" in v}
    for k,v in json.loads((OUT/"games.json").read_text()).items():
        data[k]=compare(k,v,[[samples(capture(k),k)]])
    for k,item in data.items():
        print(k,[(m,[(e["hits"],e["false"]) for e in v.values()]) for m,v in item.items() if isinstance(v,dict)])
    (OUT/"budget.json").write_text(json.dumps(data,indent=2))
