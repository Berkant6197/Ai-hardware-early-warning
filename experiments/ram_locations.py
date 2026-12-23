"""Aggregate per-day spatial repeats. No address identifiers leave the extractor."""
from concurrent.futures import ProcessPoolExecutor
from collections import Counter
import struct
import pyarrow as pa
import pyarrow.csv as csv
import numpy as np
from smartmem_days import ROOT, START, members

KEYS = ["LogTime","RankId","BankgroupId","BankId","RowId","MciAddr"]
FIELDS = ["banks","rows","addresses","peak_bank","peak_row","peak_address",
          "returning_bank","returning_row","returning_address"]


def batches(parts):
    buf=bytearray()
    header=None
    for raw in parts:
        buf.extend(raw)
        if len(buf)>=8_000_000:
            end=buf.rfind(b"\n")+1
            if header is None:
                header=bytes(buf[:buf.index(b"\n")+1])
            yield bytes(buf[:end])
            buf=bytearray(header)+buf[end:]
    if buf:
        yield bytes(buf)


def aggregate(parts):
    counts=[Counter() for _ in range(3)]
    totals=np.zeros(152,dtype=np.int64)
    for buf in batches(parts):
        data=csv.read_csv(pa.BufferReader(buf),read_options=csv.ReadOptions(use_threads=False),
                          convert_options=csv.ConvertOptions(include_columns=KEYS,
                            column_types={k:pa.float64() for k in KEYS}))
        cols=[]
        for c in data.columns:
            raw=c.fill_null(-1).to_numpy()
            raw=np.where(np.isfinite(raw)&(raw>=0)&(raw<2**53)&(raw==np.floor(raw)),raw,-1)
            cols.append(raw.astype(np.int64))
        day,rank,group,bank,row,address=cols
        day=(day-START)//86400
        ok=(day>=0)&(day<152)
        totals+=np.bincount(day[ok],minlength=152)
        if not ok.any():
            continue
        if not len(day):
            continue
        b=(rank*256+group)*256+bank
        known=(rank>=0)&(group>=0)&(bank>=0)&(rank<256)&(group<256)&(bank<256)
        for counter,key,mask in zip(counts,[b,b*2**24+row,address],
                                    [known,known&(row>=0)&(row<2**24),address>0]):
            valid=ok&mask
            if not valid.any():
                continue
            ids=key[valid]
            assert ids.max()<2**55
            keys,n=np.unique(ids*256+day[valid],return_counts=True)
            counter.update(dict(zip(keys.tolist(),n.tolist())))
    out=np.zeros((152,len(FIELDS)),dtype=np.int32)
    for i,c in enumerate(counts):
        prev={}
        for key,n in sorted(c.items()):
            loc,d=divmod(key,256)
            out[d,i]+=1
            out[d,i+3]=max(out[d,i+3],n)
            if d-prev.get(loc,-999)<=28:
                out[d,i+6]+=1
            prev[loc]=d
    return out,totals


def chunk(task):
    first,pos,n=task
    dest=ROOT/f"tez-ram-loc-{first}.npz"
    if dest.exists():
        return
    vals=[]
    totals=[]
    with open(ROOT/"tez-smartmem.zip","rb") as f:
        f.seek(pos)
        stream=members(f)
        for _ in range(n):
            name,parts=next(stream)
            try:
                v,t=aggregate(parts)
            except Exception as exc:
                raise ValueError(name,str(exc)) from exc
            vals.append(v)
            totals.append(t)
    np.savez_compressed(dest,x=vals,counts=totals)


def main():
    tasks=[]
    with open(ROOT/"tez-smartmem.zip","rb") as f:
        for i in range(-2,25000):
            if i>=0 and i%250==0:
                tasks.append((i,f.tell(),250))
            h=struct.unpack("<4s5H3I2H",f.read(30))
            f.seek(h[7]+h[-1]+h[-2],1)
    with ProcessPoolExecutor(4) as pool:
        for i,_ in enumerate(pool.map(chunk,tasks)):
            if i%10==9:
                print(i+1,flush=True)
    original=np.load(ROOT/"tez-smartmem-25000.npz")["counts"]
    result=[]
    for first,_,n in tasks:
        with np.load(ROOT/f"tez-ram-loc-{first}.npz") as r:
            np.testing.assert_array_equal(original[first:first+n],r["counts"])
            result.append(r["x"])
    np.savez_compressed(ROOT/"tez-ram-spatial.npz",x=np.concatenate(result),fields=FIELDS)


if __name__=="__main__":
    main()
