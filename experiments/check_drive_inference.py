"""Check the TS export against original Python classifiers on public data, without sending IDs."""
import json
import subprocess
from pathlib import Path
import joblib
import numpy as np
from ssd_transfer import OUT, features
from train_ssd import TEMP, sata, rules, windows
from nvme_followup import read, inputs, rule, boosted

ROOT = Path(__file__).resolve().parents[1]


def compare(rows, expected):
    code = """
    const {driveModel}=require('./backend/dist/analysis/drive-inference');
    const rows=JSON.parse(require('fs').readFileSync(0,'utf8'));
    process.stdout.write(JSON.stringify(rows.map(([d,past])=>driveModel(d,past,0))));
    """
    actual=json.loads(subprocess.check_output(['node','-e',code],cwd=ROOT,input=json.dumps(rows,allow_nan=False).encode()))
    for name, flags in expected.items():
        mismatch=sum(a is None or a[name]!=bool(b) for a,b in zip(actual,flags,strict=True))
        print(name,len(flags),'positive',int(flags.sum()),'mismatch',mismatch)
        if mismatch:
            raise AssertionError('Model export mismatch')


def check_nvme():
    d=read('')
    d=d[d.critical.eq(0)].dropna().sample(3000,random_state=37)
    x=inputs(d)
    flags=rule(d,rules())
    models=joblib.load(OUT/'nvme.joblib')
    predictions={}
    for key,bundle in models.items():
        scores=boosted(bundle['model'].decision_function(x),flags)
        predictions['errorGrowth' if key=='errors' else key]=scores>=bundle['hybrid']
    rows=d.rename(columns={'errors':'mediaErrors','reads':'unitsRead','writes':'unitsWritten'})
    rows=rows.drop(columns=['date','model','failed','drive']).assign(source='NVMe SMART',kind='SSD')
    compare([[r,[]] for r in rows.to_dict('records')],predictions)


def check_sata():
    raw=sata([TEMP/'tez-Q2_2023.sata.csv'])
    t,x=windows(raw,rules())
    bundle=joblib.load(OUT/'sata.joblib')
    model,limits=bundle['models']['transfer']
    ok=x.s9.notna() & x[['s187','s5','s197']].notna().any(axis=1)
    ids=t[ok].sample(3000,random_state=37).index
    sign=boosted(model.decision_function(features(x.loc[ids],bundle['aux'])),t.loc[ids].rule.to_numpy())
    rows=[]
    for i in ids:
        record=x.loc[i]
        def drive(delta):
            ata={}
            for k,v in record.items():
                if k.startswith('s') and np.isfinite(v):
                    n=v if not delta else v-record[f'd{delta}_'+k]
                    if np.isfinite(n) and n>=0:
                        ata[k[1:]]=int(n)
            return dict(kind='SSD',model=t.model[i],source='SATA SMART',ata=ata)
        rows.append([drive(0),[dict(time=-delta*86400000,drive=drive(delta)) for delta in (1,7)]])
    compare(rows,dict(health=sign>=limits['hybrid']))


if __name__=='__main__':
    check_nvme()
    check_sata()
