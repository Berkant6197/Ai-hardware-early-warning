"""Independent machine holdout, using frozen exported TS weights."""
from thermal_transfer import (ROOT,DEST,windows,tarfile,hashlib,io,pd,np,json,metrics,PARTS)


def score(model,x):
    if "weights" in model:
        return 1/(1+np.exp(-x@model["weights"]-model["bias"]))
    x=x.astype("float32")
    scores=[]
    for nodes in model["trees"]:
        tree=np.array(nodes)
        idx=np.zeros(len(x),dtype=int)
        for _ in range(len(tree)):
            active=np.flatnonzero(tree[idx,0]>=0)
            if not len(active):
                break
            f,t,left,right,_=tree[idx[active]].T
            idx[active]=np.where(x[active,f.astype(int)]<=t,left,right).astype(int)
        scores.append(tree[idx,4])
    return np.mean(scores,axis=0)


def main():
    path=DEST.parents[3]/"backend/src/analysis/thermal-weights.ts"
    weights=json.loads(path.read_text().split(" = ",1)[1].strip().rstrip(";"))
    tar=ROOT/"tez-m100-external.tar"
    with open(tar,"rb") as f:
        assert hashlib.file_digest(f,"md5").hexdigest()=="357f8d854509b06b21333f9f71526761"
    with tarfile.open(ROOT/"tez-m100.tar") as train:
        known=set(train.getnames())
    records={"ALL":[],"CPU_GPU":[]}
    with tarfile.open(tar) as files:
        assert not known.intersection(files.getnames())
        for member in files:
            rows=windows(pd.read_parquet(io.BytesIO(files.extractfile(member).read())))
            d=rows[rows.index+pd.Timedelta(minutes=15)>="2022-01-01"]
            series=[d[d.part==p].drop(columns=["part","target"]) for p in PARTS]
            for key,parts in [("ALL",series),("CPU_GPU",series[1:])]:
                data=pd.concat(parts,axis=1,join="inner")
                model=weights[key]
                pred=score(model,data.to_numpy())>model["threshold"]
                y=d[d.part=="CPU"].target.reindex(data.index).to_numpy()
                records[key].append(pd.DataFrame(dict(y=y,pred=pred)))
    result={}
    for key,rows in records.items():
        df=pd.concat(rows)
        result[key]=dict(nodes=len(rows),test=metrics(df.y.to_numpy(),df.pred.to_numpy()))
    print(result)
    (DEST/"external.json").write_text(json.dumps(result,indent=2))


if __name__=="__main__":
    main()
