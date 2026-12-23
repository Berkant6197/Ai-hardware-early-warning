import type { HistoryRequest, Period } from './history-period';
import type { TelemetrySummary } from '../telemetry/entities/telemetry-summary.entity';

const DAY=86400000;
const fmt=(n:number)=>n.toLocaleString('tr-TR',{maximumFractionDigits:2});
const measure=(n:number,unit:string)=>unit==='%'?'%'+fmt(n):fmt(n)+' '+unit;
const date=(t:number)=>new Date(t).toLocaleDateString('tr-TR');
const stamp=(t:number)=>new Date(t).toLocaleString('tr-TR',{dateStyle:'short',timeStyle:'short'});
type Row=TelemetrySummary;
const metrics=[
  ['CPU','İşlemci sıcaklığı','cpuTempAvg','cpuTempMax','°C'],
  ['CPU','İşlemci yükü','cpuAvg','cpuMax','%'],
  ['GPU','Ekran kartı sıcaklığı','gpuTempAvg','gpuTempMax','°C'],
  ['GPU','Ekran kartı yükü','gpuLoadAvg','gpuLoadMax','%'],
  ['GPU','Ekran kartı gücü','gpuPowerAvg',null,'W'],
  ['RAM','RAM kullanımı','ramAvg','ramMax','%'],
  ['DISK','Disk okuma','diskReadAvg',null,'MB/sn'],
  ['DISK','Disk yazma','diskWriteAvg',null,'MB/sn'],
] as const;

function summary(rows:Row[],parts:string[]){
  return metrics.filter(([part])=>parts.includes(part)).map(([,name,key,peak,unit])=>{
    let sum=0,count=0,max=-Infinity;
    const days=new Set<string>();
    for(const r of rows){
      const v=r[key];
      if(v==null)continue;
      const n=r.sensorCounts?.[key]??r.sampleCount;
      if(n<=0)continue;
      sum+=v*n;count+=n;
      days.add(date(Date.parse(r.windowStartIso)));
      if(peak && r[peak]!=null)max=Math.max(max,r[peak]!);
    }
    const avg=count?sum/count:null;
    return {name,unit,avg,days:days.size,text:avg===null?name+' ölçülmemiş.':
      name+' ortalaması '+measure(avg,unit)+(Number.isFinite(max)?', en yüksek '+measure(max,unit):'')+'.'};
  });
}

type EventCount={source:string;eventId:number;total:number};
export function periodReport(request:HistoryRequest,parts:string[],rows:Row[],events:EventCount[][],q:string){
  if(request.error)return request.error;
  const lines:string[]=[];
  const inRange=(r:Row,p:Period)=>Date.parse(r.windowStartIso)>=p.start && Date.parse(r.windowEndIso)<=p.end;
  const crashes=/mavi ekran|bsod|bugcheck|dokum/.test(q);
  for(const [index,p] of request.periods.entries()){
    const selected=rows.filter(r=>inRange(r,p));
    const hits=events[index];
    const days=new Set(selected.map(r=>date(Date.parse(r.windowStartIso))));
    const start=new Date(p.start),finish=new Date(p.end-1);
    start.setHours(0,0,0,0);finish.setHours(0,0,0,0);
    const expected=Math.round((+finish-+start)/DAY)+1;
    lines.push(p.label+' ('+stamp(p.start)+' – '+stamp(p.end)+')');
    if(!selected.length)lines.push('Bu aralıkta tamamlanmış ölçüm özeti yok.');
    else {
      lines.push(days.size+' farklı tarihte ölçüm özeti var. '+(days.size<expected?'Dönemin tamamı kayıtlı değil. ':'')+
        'İlk özet '+date(Date.parse(selected[0].windowStartIso))+', son özet '+date(Date.parse(selected.at(-1)!.windowStartIso))+'.');
      if(!crashes)lines.push(...summary(selected,parts).map(m=>m.text));
    }
    const reports=hits.filter(e=>e.eventId===1001 && /^(bugcheck|(?:microsoft-windows-)?wer-systemerrorreporting)$/i.test(e.source));
    const count=(list:EventCount[])=>list.reduce((a,g)=>a+g.total,0);
    const related=hits.filter(e=>parts.includes('GPU') && (/^display$/i.test(e.source)&&e.eventId===4101 ||
      /^nvlddmkm$/i.test(e.source)&&[13,14,153].includes(e.eventId)) ||
      parts.includes('DISK') && /^(disk|storahci|stornvme|iastor\w*)$/i.test(e.source) && [7,11,51,52,129,153].includes(e.eventId) ||
      parts.includes('RAM') && /resource-exhaustion-detector$/i.test(e.source)&&e.eventId===2004 ||
      parts.includes('CPU') && /whea-logger$/i.test(e.source)&&[18,19].includes(e.eventId));
    lines.push('Seçilen bileşenlerle ilişkili Windows kaydı '+count(related)+'.'+
      (crashes||parts.length===4?' Mavi ekran raporu '+count(reports)+'.':''));
  }
  if(!crashes && (request.split || request.periods.length===2)){
    const p=request.periods[0],split=request.split;
    const [a,b]=split?[{...p,end:split},{...p,start:split}]:request.periods;
    const left=summary(rows.filter(r=>inRange(r,a)),parts);
    const right=summary(rows.filter(r=>inRange(r,b)),parts);
    const required=Math.min(a.end-a.start,b.end-b.start)>=7*DAY?3:1;
    const differences=left.flatMap((v,i)=>{
      const w=right[i];
      if(v.avg===null||w.avg===null||Math.min(v.days,w.days)<required)return [];
      const diff=Math.round((w.avg-v.avg)*100)/100;
      return [v.name+' '+measure(v.avg,v.unit)+' → '+measure(w.avg,v.unit)+' ('+(diff>0?'+':'')+fmt(diff)+' '+(v.unit==='%'?'yüzde puanı':v.unit)+').'];
    });
    if(!differences.length)lines.push('Değişimi hesaplamak için her iki dönemde de en az '+required+' ölçüm günü gerekiyor. Karşılaştırma için veri yetersiz.');
    else lines.push((split?'İlk ve ikinci yarının ortalamaları (ayrım '+stamp(b.start)+')':'İki dönemin ortalamaları')+
      '\n'+differences.join('\n')+'\nYük ve kullanım süresi değişmiş olabilir. Bu fark tek başına arıza göstermez.');
  }
  if(parts.includes('DISK') && /doluluk|bos alan|dolu|kapasite|omur|asinma/.test(q))
    lines.push('Bu özetlerde geçmiş disk doluluğu ve SMART aşınması bulunmuyor. Okuma ve yazma hızından bunlar çıkarılamaz.');
  if(/oyun|valorant/.test(q))lines.push('Özetler tüm kullanımı kapsar. Yalnız oyun anları bu verilerden ayrılamaz.');
  return lines.join('\n');
}
