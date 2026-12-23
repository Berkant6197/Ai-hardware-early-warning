import type { TelemetrySummary } from '../telemetry/entities/telemetry-summary.entity';
import { minuteSeries } from './component-model';
import { thermalWeights } from './thermal-weights';

type Part = 'RAM'|'CPU'|'GPU';
type Spec = {threshold:number;validated:boolean;weights?:number[];bias?:number;trees?:number[][][]};
const parts:Part[]=['RAM','CPU','GPU'];
const fields={RAM:'ramTempAvg',CPU:'cpuTempAvg',GPU:'gpuTempAvg'} as const;
const mean=(xs:number[])=>xs.reduce((a,b)=>a+b,0)/xs.length;
const quarter=900000;

export function scoreThermal(spec:Spec,x:number[]) {
  if (spec.weights) return 1/(1+Math.exp(-(spec.bias!+spec.weights.reduce((s,w,i)=>s+w*x[i],0))));
  return mean(spec.trees!.map(tree=>{
    let node=tree[0];
    while(node[0]>=0) node=tree[Math.fround(x[node[0]])<=node[1]?node[2]:node[3]];
    return node[4];
  }));
}

// Match the 48 preceding quarters and four most recent quarters used in training.
export function thermalFeatures(values:(number|null)[]) {
  if(values.length!==52) return null;
  const old=values.slice(0,48).filter((v):v is number=>v!==null);
  const recent=values.slice(48).filter((v):v is number=>v!==null);
  if(old.length<36 || recent.length!==4) return null;
  const ref=mean(old);
  const sd=Math.sqrt(mean(old.map(t=>(t-ref)**2)));
  return [recent[3],recent[3]-recent[0],Math.max(...recent)-Math.min(...recent),
    mean(recent)-ref,(recent[3]-ref)/Math.max(1,sd),sd];
}

export function thermalTransfer(rows:TelemetrySummary[],host:string,end:number) {
  const cut=Math.floor(end/3600000)*3600000;
  const minutes=minuteSeries(rows,host,cut);
  const features=parts.map(part=>{
    const buckets=Array.from({length:52},()=>new Map<number,number>());
    for(const row of minutes){
      const time=Date.parse(row.windowStartIso);
      const index=52+Math.floor((time-cut)/quarter);
      const key=fields[part], t=row[key];
      if(index>=0 && index<52 && t!=null && t>=1 && t<=125 &&
         (row.sensorCounts?.[key]??row.sampleCount)>=4) buckets[index].set(time,t);
    }
    return thermalFeatures(buckets.map(b=>b.size>=12?mean([...b.values()]):null));
  });
  const evaluate=(key:Part|'ALL'|'CPU_GPU',x:number[]|null)=>{
    const model:Spec=thermalWeights[key];
    if(!x) return {key,status:'missing',high:false};
    const score=scoreThermal(model,x);
    return {key,status:model.validated?'shadow':'unvalidated',high:model.validated && score>model.threshold};
  };
  const results=parts.map((part,i)=>evaluate(part,features[i]));
  if(!features[0] && features[1] && features[2]){
    results.push(evaluate('CPU_GPU',[...features[1],...features[2]]));
  } else {
    results.push(evaluate('ALL',features.every(x=>x!==null)?features.flat() as number[]:null));
  }
  return {cut,results};
}
