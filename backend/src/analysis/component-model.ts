import type { TelemetrySummary } from '../telemetry/entities/telemetry-summary.entity';

type Part = 'CPU'|'GPU'|'RAM';
const MINUTE = 60000;
const finite = (v:unknown):v is number => typeof v==='number' && Number.isFinite(v);
const specs = {
  CPU:{name:'İşlemci sıcaklığı', unit:'°C', floor:6, target:'cpuTempAvg'},
  GPU:{name:'Ekran kartı sıcaklığı', unit:'°C', floor:5, target:'gpuTempAvg'},
  RAM:{name:'RAM kullanımı', unit:'%', floor:8, target:'ramAvg'},
} as const;

export function minuteSeries(rows:TelemetrySummary[], host:string, end:number) {
  return rows.filter(s=>s.host===host && s.windowType==='1m' && s.deviceWindowKey &&
    s.sampleCount>=4 && Date.parse(s.windowEndIso)<=end &&
    Date.parse(s.windowStartIso)>=end-7*86400000 && Date.parse(s.windowEndIso)%MINUTE===0 &&
    Date.parse(s.windowEndIso)-Date.parse(s.windowStartIso)===MINUTE)
    .sort((a,b)=>a.windowEndIso.localeCompare(b.windowEndIso));
}

function features(part:Part,a:TelemetrySummary,b:TelemetrySummary) {
  const key=specs[part].target;
  const first=a[key], current=b[key];
  if (!finite(first)||!finite(current)||Date.parse(b.windowEndIso)-Date.parse(a.windowEndIso)!==MINUTE) return null;
  const x=[current,current-first,b.cpuAvg,b.ramAvg,Math.log1p(b.diskReadAvg+b.diskWriteAvg),b.errorCount];
  if (part==='GPU') x.push(b.gpuLoadAvg??NaN,b.gpuVramAvg??NaN,b.gpuPowerAvg??NaN);
  if (part==='CPU') x.push(b.cpuMax,b.cpuAvg-a.cpuAvg);
  if (part==='RAM') x.push(b.ramMax,b.gpuVramAvg??0);
  return x.every(finite)?x:null;
}

export function examples(rows:TelemetrySummary[],part:Part) {
  const key=specs[part].target;
  return rows.slice(1,-1).flatMap((b,i)=>{
    const x=features(part,rows[i],b);
    const next=rows[i+2][key];
    if (!x || !finite(next) || Date.parse(rows[i+2].windowStartIso)!==Date.parse(b.windowEndIso)) return [];
    return [{x,y:next-x[0],end:Date.parse(rows[i+2].windowEndIso)}];
  });
}

type Example=ReturnType<typeof examples>[number];
export function fitComponent(rows:Example[]) {
  if (rows.length<90) return null;
  const n=rows.length;
  const mean=rows[0].x.map((_,j)=>rows.reduce((s,r)=>s+r.x[j],0)/n);
  const scale=mean.map((m,j)=>Math.max(.01,Math.sqrt(rows.reduce((s,r)=>s+(r.x[j]-m)**2,0)/n)));
  const offset=rows.reduce((s,r)=>s+r.y,0)/n;
  // Standardized ridge regression on the next minute's change, with unpenalized intercept.
  const matrix=mean.map((_,i)=>[...mean.map((_,j)=>i===j?10:0),0]);
  for (const r of rows) {
    const z=r.x.map((v,j)=>(v-mean[j])/scale[j]);
    for (let i=0;i<z.length;i++) {
      for (let j=0;j<z.length;j++) matrix[i][j]+=z[i]*z[j];
      matrix[i][z.length]+=z[i]*(r.y-offset);
    }
  }
  for (let i=0;i<matrix.length;i++) {
    const pivot=matrix[i][i];
    matrix[i]=matrix[i].map(v=>v/pivot);
    for (let k=0;k<matrix.length;k++) if (k!==i) {
      const factor=matrix[k][i];
      for (let j=i;j<=matrix.length;j++) matrix[k][j]-=factor*matrix[i][j];
    }
  }
  return {n,mean,scale,offset,weights:matrix.map(r=>r[r.length-1])};
}

type Fit=NonNullable<ReturnType<typeof fitComponent>>;
export function estimate(model:Fit,x:number[]) {
  return model.offset+x.reduce((s,v,j)=>s+model.weights[j]*(v-model.mean[j])/model.scale[j],0);
}

export function chooseModel(rows:Example[]) {
  const n=Math.floor(rows.length*.8);
  const candidate=fitComponent(rows.slice(0,n));
  if (!candidate) return null;
  const val=rows.slice(n);
  const error=val.map(r=>Math.abs(estimate(candidate,r.x)-r.y)).sort((a,b)=>a-b);
  const mae=error.reduce((a,b)=>a+b,0)/val.length;
  const naive=val.reduce((s,r)=>s+Math.abs(r.y),0)/val.length;
  return {model:fitComponent(rows)!,enabled:mae<naive,mae,naive,p95:error[Math.floor(.95*error.length)]};
}

export function componentModels(history:TelemetrySummary[],host:string,end:number) {
  const rows=minuteSeries(history,host,end);
  return (['CPU','GPU','RAM'] as const).map(part=>{
    const s=specs[part];
    const wait={part,high:false,text:s.name+' modeli için yeterli güncel ve kesintisiz ölçüm yok.'};
    if (rows.length<3 || end-Date.parse(rows.at(-1)!.windowEndIso)>2*MINUTE) return wait;
    // Keep the two most recent targets entirely outside fitting and validation.
    const history=examples(rows,part);
    const last=Date.parse(rows.at(-1)!.windowEndIso);
    const recent=history.filter(r=>r.end>last-2*MINUTE);
    const fitted=chooseModel(history.filter(r=>r.end<=last-2*MINUTE));
    const x=features(part,rows.at(-2)!,rows.at(-1)!);
    if (!fitted || !x) return wait;
    const {model,enabled,p95}=fitted;
    const high=enabled && recent.length===2 && recent.every(r=>r.y-estimate(model,r.x)>Math.max(s.floor,p95));
    const next=Math.min(part==='RAM'?100:125,Math.max(0,x[0]+estimate(model,x)));
    const text=s.name+' · '+model.n+' örnek. '+(enabled?
      'Bir sonraki dakika için tahmin '+next.toFixed(1)+' '+s.unit+'.'+(high?' Son iki ölçüm beklenenden yüksek.':''):
      'Doğrulamada son değeri kullanmak daha iyi veya eşit sonuç verdi. Model uyarısı kapalı.');
    return {part,high,enabled,n:model.n,text,forecast:enabled?next:null,mae:fitted.mae,baseline:fitted.naive};
  });
}
