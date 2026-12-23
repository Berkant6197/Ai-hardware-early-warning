"""Exploratory last five calendar days. Frozen policies, truncated follow-up."""
import pandas as pd
from ram_spatial_model import ROOT,OUT,np,joblib,spatial,json


def main():
    r=np.load(ROOT/"tez-smartmem-25000.npz")
    x,a=r["counts"],r["alarms"]
    z=np.load(ROOT/"tez-ram-spatial.npz")["x"]
    stored=joblib.load(OUT/"ram_spatial.joblib")
    base=joblib.load(OUT/"ram.joblib")
    day0=147
    active=a>=day0
    events=active&(a<152)
    first={name:np.full(len(a),999) for name in stored["thresholds"]}
    for day in range(day0,152):
        known,rows=spatial(x,z,day)
        mask=known&(a>=day)
        for name,t in stored["thresholds"].items():
            if name=="weekly":
                if day!=day0:
                    continue
                from ram_cadence import features
                vals=pd.DataFrame(features(x,day)[0][mask],columns=base["features"])
                m=base["model"]
            else:
                n,m=stored["models"][name]
                vals=rows[mask,:n]
            idx=np.flatnonzero(mask)[m.predict_proba(vals)[:,1]>t]
            first[name][idx]=np.minimum(first[name][idx],day)
    report={}
    for name,days in first.items():
        alerted=days<152
        report[name]=dict(events=int(events.sum()),caught=int((events&alerted).sum()),
                          unmatched_within_five_days=int((alerted&~events).sum()),
                          at_least_24h=int((events&alerted&(days<a)).sum()))
    print(report)
    (OUT/"ram_final_days.json").write_text(json.dumps(report,indent=2))


if __name__=="__main__":
    main()
