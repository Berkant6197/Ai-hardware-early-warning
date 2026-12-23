"""Forecast first Nagios critical state in next hour, never a component failure."""
import io
import tarfile
import hashlib
from compare_components import DEST, ROOT, operating, metrics, np, pd, json
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler
from sklearn.pipeline import make_pipeline
from sklearn.tree import DecisionTreeClassifier
from sklearn.ensemble import ExtraTreesClassifier

PARTS={"RAM":r"^dimm\d+_temp_avg$", "CPU":r"^p\d+_core\d+_temp_avg$",
       "GPU":r"^gpu\d+_core_temp_avg$"}


def windows(a):
    a=a.set_index("timestamp").sort_index().asfreq("15min")
    state=a.value.astype(float)
    future=pd.concat([state.shift(-j) for j in range(1,5)],axis=1)
    valid=(state.eq(0).rolling(4).sum()==4)&future.isin([0,2]).all(axis=1)
    valid &= a.index.minute==45
    target=future.eq(2).any(axis=1)
    result=[]
    for part,pattern in PARTS.items():
        t=a.filter(regex=pattern).max(axis=1)
        t=t.where(t.between(1,125))
        ref=t.shift(4).rolling(48,min_periods=36)
        hourly=t.rolling(4)
        rows=pd.DataFrame(dict(last=t,change=t-t.shift(3),spread=hourly.max()-hourly.min(),
                               offset=hourly.mean()-ref.mean(), z=(t-ref.mean())/ref.std(ddof=0).clip(lower=1),
                               variation=ref.std(ddof=0),target=target,part=part))
        result.append(rows[valid].dropna())
    return pd.concat(result)


def source():
    cache=ROOT/"tez-m100-nodes.parquet"
    if not cache.exists():
        tar=ROOT/"tez-m100.tar"
        with open(tar,"rb") as f:
            assert hashlib.file_digest(f,"md5").hexdigest()=="8c06f6ea698fe13cf96dffb43487998e"
        with tarfile.open(tar) as files:
            frames=[]
            for member in files:
                a=pd.read_parquet(io.BytesIO(files.extractfile(member).read()))
                frames.append(windows(a).assign(node=member.name))
        pd.concat(frames).to_parquet(cache)
    return pd.read_parquet(cache)


def export(tree):
    t=tree.tree_
    return [[int(t.feature[i]),float(t.threshold[i]),int(t.children_left[i]),
             int(t.children_right[i]),float(t.value[i,0,1])] for i in range(t.node_count)]


def train(data):
    estimates={}
    report={}
    frames={part:data[data.part==part].reset_index().set_index(["node","timestamp"]).drop(columns="part")
            for part in PARTS}
    combined=pd.concat([f.drop(columns="target").add_prefix(k) for k,f in frames.items()],
                       axis=1,join="inner")
    combined["target"]=frames["CPU"].target.reindex(combined.index)
    pair=pd.concat([frames["CPU"].add_prefix("cpu_"),
                    frames["GPU"].drop(columns="target").add_prefix("gpu_")],
                   axis=1,join="inner").rename(columns={"cpu_target":"target"})
    frames["CPU_GPU"]=pair
    frames["ALL"]=combined
    for part,d in frames.items():
        d=d.reset_index(level="node",drop=True)
        cut=d.index+pd.Timedelta(minutes=15)
        train=cut<"2021-10-01"
        val=(cut>="2021-10-01")&(cut<"2022-01-01")
        test=cut>="2022-01-01"
        x=d.drop(columns=["target"]).to_numpy()
        y=d.target.to_numpy()
        report[part]=dict(train=int(train.sum()),train_events=int(y[train].sum()),models={})
        winner=None
        for name,model in [
            ("absolute",DecisionTreeClassifier(max_depth=4,min_samples_leaf=100,class_weight="balanced",random_state=4)),
            ("logistic",make_pipeline(StandardScaler(),LogisticRegression(C=.1,class_weight="balanced"))),
            ("tree",DecisionTreeClassifier(max_depth=5,min_samples_leaf=100,class_weight="balanced",random_state=4)),
            ("forest",ExtraTreesClassifier(n_estimators=20,max_depth=5,min_samples_leaf=100,class_weight="balanced",random_state=4,n_jobs=2))]:
            X=x[:,np.arange(x.shape[1])%6<3] if name=="absolute" else x
            model.fit(X[train],y[train])
            v=model.predict_proba(X[val])[:,1]
            rank,t=operating(v,y[val])
            scores=model.predict_proba(X[test])[:,1]
            _,t5=operating(v,y[val],.05)
            report[part]["models"][name]=dict(validation=metrics(y[val],v>t),test=metrics(y[test],scores>t),
                                              test5=metrics(y[test],scores>t5))
            if name=="absolute" or winner and rank<=winner[0]:
                continue
            winner=rank,name
            spec=dict(name=name,threshold=t,validated=bool(rank[0]))
            if name=="logistic":
                scaler,lr=model.steps[0][1],model.steps[1][1]
                weights=lr.coef_[0]/scaler.scale_
                spec.update(weights=weights.tolist(),bias=float(lr.intercept_[0]-weights@scaler.mean_))
            else:
                spec.update(trees=[export(tree) for tree in (model.estimators_ if name=="forest" else [model])])
            sample=X[test][:4]
            spec["check"]=[sample.tolist(),model.predict_proba(sample)[:,1].tolist()]
            estimates[part]=spec
        report[part]["selected"]=winner[1]
        print(part,winner,report[part]["models"][winner[1]]["test"],flush=True)
    (DEST/"thermal.json").write_text(json.dumps(report,indent=2))
    path=DEST.parents[3]/"backend/src/analysis/thermal-weights.ts"
    path.write_text("// Generated by experiments/thermal_transfer.py\nexport const thermalWeights = "+
                    json.dumps(estimates,separators=(",",":"))+";\n",encoding="utf8")


if __name__=="__main__":
    train(source())
