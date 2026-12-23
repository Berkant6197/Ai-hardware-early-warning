"""SmartMem ablation. Train and calibrate on 15k modules. Paired replay on two cohorts."""
from ram_cadence import ROOT, OUT, features, measure, replay, joblib, np, json
from sklearn.ensemble import ExtraTreesClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler


def spatial(x,z,day):
    old,time=features(x,day)
    known=old[:,3]>0
    week=z[:,max(0,day-7):day]
    total=week.sum(1)
    peak=week[:,:,3:6].max(1)
    loc=np.column_stack([z[:,day-1],total,peak,
                         total[:,6:]/np.maximum(1,total[:,:3]),
                         peak/np.maximum(1,old[:,1,None]),
                         (week[:,:,6:]>0).sum(1)])
    return known,np.column_stack([time,np.log1p(loc)])


def fit(x,z,a):
    samples=[]
    labels=[]
    for day in range(7,91):
        known,row=spatial(x,z,day)
        active=known&(a>=day)
        samples.append(row[active])
        labels.append(a[active]==day)
    X,y=np.vstack(samples),np.concatenate(labels)
    models={}
    for size,label in [(10,"time"),(X.shape[1],"spatial")]:
        for name,m in [
            ("logit",make_pipeline(StandardScaler(),LogisticRegression(C=.1,class_weight="balanced",max_iter=500))),
            ("trees",ExtraTreesClassifier(n_estimators=48,max_depth=9,min_samples_leaf=20,
                                          class_weight="balanced",random_state=71,n_jobs=2))]:
            models[label+"_"+name]=(size,m.fit(X[:,:size],y))
    return models


def evaluate(x,z,a,models,start,base):
    s,d=replay(x,a,start,[],base)
    s=s[:,:,:1]
    scores=[]
    for monday in range(start,start+28,7):
        block=np.full((len(a),7,len(models)),-np.inf)
        for j in range(7):
            day=monday+j
            known,vals=spatial(x,z,day)
            valid=known&(a>=day)
            for k,(size,m) in enumerate(models.values()):
                block[valid,j,k]=m.predict_proba(vals[valid,:size])[:,1]
        scores.append(block[a>=monday])
    return np.concatenate([s,np.concatenate(scores)],axis=2),d


def main():
    r=np.load(ROOT/"tez-smartmem-25000.npz")
    x,a=r["counts"],r["alarms"]
    z=np.load(ROOT/"tez-ram-spatial.npz")["x"]
    base=joblib.load(OUT/"ram.joblib")
    models=fit(x[:15000],z[:15000],a[:15000])
    names=["weekly",*models]
    val,d=evaluate(x[:15000],z[:15000],a[:15000],models,91,base)
    budget=measure(val,d,0,base["threshold"])["false"]
    limits=[base["threshold"]]+[float(np.sort(val[d>=7,:,k].max(1))[::-1][int(.9*budget)])
                              for k in range(1,len(names))]
    def summary(scores,delta):
        return {n:measure(scores,delta,k,limits[k]) for k,n in enumerate(names)}
    validation=summary(val,d)
    winner=max(names[3:], key=lambda n:(validation[n]["caught"],-validation[n]["false"]))
    result=dict(validation=validation,selected=winner,limits=limits)
    for name,sl in [("original",slice(15000)),("additional",slice(15000,None))]:
        result[name]=summary(*evaluate(x[sl],z[sl],a[sl],models,119,base))
    assert result["original"]["weekly"]["false"]==1119
    joblib.dump(dict(models=models,thresholds=dict(zip(names,limits)),selected=winner),
                OUT/"ram_spatial.joblib",compress=3)
    (OUT/"ram_spatial.json").write_text(json.dumps(result,indent=2))
    print(result)


if __name__=="__main__":
    main()
