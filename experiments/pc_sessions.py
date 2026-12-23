"""Reduce verified original PC monitor files to non-overlapping 10-second medians."""
import csv
import sys
import re
import numpy as np
import pandas as pd
from pc_archive import ROOT

FIELDS={"load":"/intelcpu/0/load/0","w":"/intelcpu/0/power/0","ram":"/ram/load/0",
        "gt":"/gpu/0/temperature/0","gl":"/gpu/0/load/0","gc":"/gpu/0/clock/0",
        "gw":"/gpu/0/power/0","rpm":"/gpu/0/fan/0","ctrl":"/gpu/0/control/0"}


def reduce_file(p):
    with p.open(encoding="utf-8-sig",errors="replace") as f:
        reader=csv.reader(f)
        keys,names=next(reader),next(reader)
    keys=[re.sub(r"^/(gpu-nvidia|nvidiagpu|atigpu)/","/gpu/",key) for key in keys]
    sel={keys.index(v):k for k,v in FIELDS.items() if v in keys}
    for i,key in enumerate(keys):
        if key.startswith("/intelcpu/0/temperature/") and names[i]=="CPU Package":
            sel[i]="ct"
        if key.startswith("/intelcpu/0/clock/") and names[i].startswith("CPU Core #"):
            sel[i]="clock"+str(i)
    df=pd.read_csv(p,skiprows=2,header=None,usecols=[0,*sel],encoding_errors="replace",low_memory=False)
    raw=len(df)
    t=pd.to_datetime(df.pop(0),format="%m/%d/%Y %H:%M:%S",errors="coerce")
    df=df.rename(columns=sel).apply(pd.to_numeric,errors="coerce")
    clocks=df.filter(regex="^clock")
    df["cc"]=clocks.where(clocks.ge(100)&clocks.le(8000)).median(axis=1)
    df=df.reindex(columns=[*FIELDS,"ct","cc"])
    df.index=t
    df=df.loc[df.index.notna() & ~df.index.duplicated()].sort_index()
    assert len(df)>.6*raw,p.name
    for col in df:
        lo,hi=(0,100) if col in ["load","ram","gl","ctrl"] else (1,125) if col in ["ct","gt"] else (0,10000)
        df[col]=df[col].where(df[col].between(lo,hi))
    groups=df.groupby(df.index.floor("10s"))
    out=groups.median().where(groups.count()>=6)
    out.index.name="time"
    out["device"]=p.name.split("-")[0]
    out["source"]=p.name
    return out,raw


if __name__=="__main__":
    frames=[]
    n=0
    folder=ROOT/"extra" if "--extra" in sys.argv else ROOT
    for p in sorted(folder.glob("*.csv")):
        frame,raw=reduce_file(p)
        frames.append(frame)
        n+=raw
    df=pd.concat(frames).sort_index()
    print(len(frames),n,df.shape)
    print(df.groupby("device").max(numeric_only=True).to_string())
    print(df.groupby("device").count().to_string())
    df.to_parquet(folder/"sessions.parquet")
