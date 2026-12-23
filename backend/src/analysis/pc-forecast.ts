import type { TelemetrySummary } from '../telemetry/entities/telemetry-summary.entity';
import type { CoolingPoint } from './cooling-profile';
import type { HardwareErrorEvent } from '../telemetry/entities/hardware-error-event.entity';

const H=3600000;
const parts=['CPU','GPU','RAM'] as const;
type Part=typeof parts[number];
type Point=CoolingPoint & {time:number};
type Row={t:number,peak:number,x:(number|null)[]};
type Pair=Row & {future:number};
const mean=(xs:number[])=>xs.reduce((a,b)=>a+b,0)/xs.length;
const median=(xs:number[])=>{
  const sorted=[...xs].sort((a,b)=>a-b);
  return (sorted[Math.floor(xs.length/2)]+sorted[Math.floor((xs.length-1)/2)])/2;
};
const round=(v:number)=>Math.round(v*100)/100;

// Only local, completed hours. Missing power, fan and PWM measurements are not zero.
function series(hours:TelemetrySummary[],points:Point[],part:Part,device:string|null){
  const rows:Row[]=[];
  const bins=new Map<number,Point[]>();
  for(const p of points){
    if(p.part!==part || p.device!==device) continue;
    const t=Math.ceil(p.time/H)*H;
    if(!bins.has(t)) bins.set(t,[]);
    bins.get(t)!.push(p);
  }
  const key=part==='CPU'?'cpuTempAvg':part==='GPU'?'gpuTempAvg':'ramAvg';
  for(const s of hours){
    const t=Date.parse(s.windowEndIso);
    const peak=part==='CPU'?s.cpuTempMax:part==='GPU'?s.gpuTempMax:s.ramMax;
    const avg=s[key];
    if(peak==null || avg==null || !Number.isFinite(avg+peak) ||
      (key!=='ramAvg' && (s.sensorCounts?.[key]??s.sampleCount)<s.sampleCount*.75)) continue;
    const samples=bins.get(t)??[];
    const sensor=(k:'watts'|'rpm'|'control'|'temp'|'load')=>{
      const vals=samples.map(v=>v[k]).filter((v):v is number=>v!=null && Number.isFinite(v));
      return vals.length?median(vals):null;
    };
    const prior=rows.at(-1);
    const prev=prior && prior.t===t-H?prior:null;
    const errors=Math.log1p(s.errorCount||0);
    rows.push({t,peak,x:[avg,peak,s.cpuAvg,s.ramAvg,s.gpuLoadAvg,s.gpuPowerAvg,
      errors,prev?peak-prev.peak:null,prev?prev.x[6]:null,
      sensor('watts'),sensor('rpm'),sensor('control'),sensor('temp'),sensor('load')]});
  }
  return rows;
}

// k-nearest historical sequences, distance normalized in physical units.
function predict(pool:Pair[],row:Row){
  const scale=[5,5,15,10,15,20,1,5,1,10,300,10,5,15];
  const neighbors=pool.slice(-180).map(p=>{
    let sum=0,n=0;
    row.x.forEach((x,i)=>{
      const y=p.x[i];
      if(x==null || y==null) return;
      sum+=Math.min(16,((x-y)/scale[i])**2);
      n++;
    });
    return {distance:sum/Math.max(n,1),y:p.future};
  }).sort((a,b)=>a.distance-b.distance).slice(0,7);
  return [row.peak,median(pool.slice(-24).map(p=>p.future)),median(neighbors.map(p=>p.y))];
}

export function backtestPeak(rows:Row[],span:number,end:number,part:Part){
  const pairs:Pair[]=[];
  const horizon=span*H;
  const minimum=span===1?1:span===24?4:16;
  for(let i=0;i<rows.length;i++){
    const row=rows[i];
    if(row.t+horizon>end) break;
    const future:Row[]=[];
    for(let j=i+1;j<rows.length && rows[j].t<=row.t+horizon;j++) future.push(rows[j]);
    if(future.length<minimum) continue;
    if(span===168 && new Set(future.map(r=>Math.floor((r.t-row.t-1)/(24*H)))).size<4) continue;
    pairs.push({...row,future:Math.max(...future.map(r=>r.peak))});
  }
  const methods=['last','median','neighbors'];
  const scores:{end:number;err:number[];chosen:number}[]=[];
  const select=(t:number)=>{
    const past=scores.filter(s=>s.end<=t).slice(-48);
    if(past.length<8) return 0;
    const mae=methods.map((_,i)=>mean(past.map(s=>s.err[i])));
    return mae.indexOf(Math.min(...mae));
  };
  // An error may affect selection only after the entire forecast horizon closes.
  for(let i=Math.max(0,pairs.length-144);i<pairs.length;i++){
    const p=pairs[i];
    const pool=pairs.filter(r=>r.t+horizon<=p.t);
    if(pool.length<12) continue;
    const pred=predict(pool,p);
    scores.push({end:p.t+horizon,chosen:select(p.t),err:pred.map(x=>Math.abs(x-p.future))});
  }
  const last=rows.at(-1);
  const ready=last && last.t===Math.floor(end/H)*H && scores.length>=8;
  const candidate=select(end);
  // Do not promote a rolling selector that has underperformed persistence.
  const chosen=scores.length && mean(scores.map(s=>s.err[s.chosen]))<mean(scores.map(s=>s.err[0]))
    ? candidate : 0;
  return {part,hours:span,observedPairs:pairs.length,tests:scores.length,
    baselineMae:scores.length?round(mean(scores.map(s=>s.err[0]))):null,
    selectedMae:scores.length?round(mean(scores.map(s=>s.err[s.chosen]))):null,
    preferred:methods[chosen],method:ready?methods[chosen]:'learning',
    peak:ready?round(predict(pairs,last!)[chosen]):null};
}

// Retrospective pairs are descriptive only. A missing crash record isn't proof of health.
export function incidentPatterns(events:HardwareErrorEvent[],host:string,end:number){
  const stamps=new Map<string,{t:number;code:string}>();
  for(const e of events){
    const t=Number(e.occurredAtMs??Date.parse(e.occurredAtIso));
    if(e.host!==host || !Number.isFinite(t) || t>end || t<=end-90*24*H) continue;
    const src=e.source.toLowerCase().replace(/^microsoft-windows-/,'');
    const crash=e.eventId===1001 && ['bugcheck','wer-systemerrorreporting'].includes(src);
    if(!crash && !['whea-logger','display','nvlddmkm','amdkmdag','disk','stornvme',
        'storahci','resource-exhaustion-detector','memorydiagnostics-results'].includes(src)) continue;
    const code=crash?'bugcheck':src+'/'+e.eventId;
    stamps.set(t+'|'+code,{t,code});
  }
  const ordered=[...stamps.values()].sort((a,b)=>a.t-b.t);
  const pairs=new Map<string,{last:number;occurrences:number;followed:number}>();
  let previous:{t:number;code:string}|undefined;
  let lastCrash=-Infinity,crashes=0;
  const pending=new Set<string>();
  for(const {t,code} of ordered){
    if(code==='bugcheck'){
      if(t-lastCrash>=H){
        crashes++;
        for(const key of pending){
          const pair=pairs.get(key)!;
          if(pair.last<=t-60000 && pair.last>=t-24*H) pair.followed++;
        }
      }
      pending.clear();
      lastCrash=t;
      previous=undefined;
      continue;
    }
    if(previous && t>previous.t && t-previous.t<=H){
      const key=previous.code+' → '+code;
      const pair=pairs.get(key)??{last:-Infinity,occurrences:0,followed:0};
      if(t-pair.last>=H) pair.occurrences++;
      pair.last=t;
      pairs.set(key,pair);
      pending.add(key);
    }
    previous={t,code};
  }
  const repeated=[...pairs].filter(([,p])=>p.followed>=2)
    .map(([sequence,p])=>({sequence,episodes:p.occurrences,followed:p.followed,recent:p.last>end-H}));
  return {crashes,repeated};
}

export function pcForecast(history:TelemetrySummary[],host:string,end:number,points:Point[],
    devices:Record<'CPU'|'GPU',string|null>){
  const hours=history.filter(s=>s.host===host && s.deviceWindowKey && s.windowType==='1h' &&
    (s.observedMinutes??0)>=40 && s.sampleCount>0 && Date.parse(s.windowEndIso)<=end &&
    Date.parse(s.windowEndIso)%H===0 && Date.parse(s.windowEndIso)-Date.parse(s.windowStartIso)===H)
    .sort((a,b)=>a.windowEndIso.localeCompare(b.windowEndIso));
  const forecasts=parts.flatMap(part=>{
    const rows=series(hours,points,part,part==='RAM'?null:devices[part]);
    return [1,24,168].map(h=>backtestPeak(rows,h,end,part));
  });
  const text=forecasts.filter(p=>p.peak!=null).map(p=>
    p.part+' '+(p.hours===168?'7 günlük':p.hours+' saatlik')+' tahmini tepe '+p.peak+
    (p.part==='RAM'?'% kullanım':' °C')).join(', ');
  return {forecasts,text:text?'Bu bilgisayarda ölçüm yapılan saatler için '+text+
    '. Bunlar arıza olasılığı değildir.':'Yerel tepe tahmini için yeterli güncel saatlik ölçüm bekleniyor.'};
}
