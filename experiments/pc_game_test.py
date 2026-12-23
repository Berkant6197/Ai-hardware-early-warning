"""Sec-level performance events from raw gaming captures, not hardware defects."""
import hashlib
import json
import numpy as np
import pandas as pd
from pc_warning_test import ROOT,OUT,run
from pc_archive import get

REV="6dc50486ac5289c10c99704234ec3fe38d5b4421"
BASE="https://raw.githubusercontent.com/xD3I/Benchmarks/"+REV+"/examples/"


def capture(name):
    meta=ROOT.parent/"tez-Benchmarks.json"
    if not meta.exists():
        get("https://api.github.com/repos/xD3I/Benchmarks/git/trees/"+REV+"?recursive=1",meta)
    tree=json.loads(meta.read_text(encoding="utf8"))
    assert tree["sha"]==REV
    p=ROOT.parent/("tez-"+name+".csv")
    if not p.exists():
        get(BASE+name+".csv",p)
    sha=next(r["sha"] for r in tree["tree"] if r["path"]=="examples/"+name+".csv")
    assert hashlib.sha1(f"blob {p.stat().st_size}\0".encode()+p.read_bytes()).hexdigest()==sha
    if name=="frameview-1-6":
        cols=["TimeInSeconds","MsBetweenPresents","CPUUtil(%)","CPU Package Temp(C)",
              "GPU1Util(%)","GPU1Temp(C)","GPU1Clk(MHz)","GPUOnlyPwr(W) (API)"]
        d=pd.read_csv(p,usecols=cols)[cols]
    else:
        d=pd.read_csv(p,skiprows=6)[["elapsed","frametime","cpu_load","cpu_temp","gpu_load",
                                    "gpu_temp","gpu_core_clock","gpu_power"]]
        d["elapsed"]=d.elapsed/1e9
    d.columns=["t","ms","cpu","ct","gpu","gt","clock","power"]
    assert d.t.is_monotonic_increasing
    # Last frame interval belongs to its presentation time.
    d["t"]-=d.t.iloc[0]
    return d


def samples(d,name):
    # Predict whether a frame exceeds the 120 Hz frame budget, 0.25–1.25 s ahead.
    limit=1000/120
    end=int(d.t.max())
    times=d.t.to_numpy()
    vals=d.drop(columns="t").to_numpy()
    rows=[]
    for cut in range(1,end-1):
        i,j,k,l=np.searchsorted(times,[cut-1,cut,cut+.25,cut+1.25])
        if min(j-i,l-k)<6 or np.max(vals[i:j,0])>=limit:
            continue
        part=int(cut>=end*.6)+int(cut>=end*.8)
        if any(cut-1<boundary<cut+1.25 for boundary in [end*.6,end*.8]):
            continue
        prev=vals[i:j]
        x=np.r_[prev.mean(0),prev.std(0),prev.max(0),prev[-1]-prev[0]]
        slow=vals[k:l,0]>=limit
        rows.append((x,bool(slow.any()),prev[:,0].max(),times[k+slow.argmax()]-cut,part,name))
    return tuple(np.asarray(v) for v in zip(*rows))


if __name__=="__main__":
    OUT.mkdir(exist_ok=True,parents=True)
    results={}
    for name in ["frameview-1-6","mangohud"]:
        df=capture(name)
        report=run(name,[samples(df,name)])
        report.update(source_rows=len(df),seconds=float(df.t.max()))
        results[name]=report
        print(name,report)
    (OUT/"games.json").write_text(json.dumps(results,indent=2))
