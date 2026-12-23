import type { DiagnosticContext } from './slcp-prompt.builder';
import type { HardwareErrorEvent } from '../telemetry/entities/hardware-error-event.entity';
import type { TelemetrySummary } from '../telemetry/entities/telemetry-summary.entity';
import { heatPatterns, crashRecords } from '../analysis/history-insights';

type Part = 'CPU'|'GPU'|'RAM'|'DISK';
const topics: Record<string,Part[]> = {
  heat:['CPU'],clock:['CPU'],ryzen:['CPU','RAM'],whea:['CPU','RAM'],
  gpu_heat:['GPU'],black:['GPU'],nvidia:['GPU'],video:['GPU'],discord:['GPU'],
  memtest:['RAM'],memory:['RAM'],disk:['DISK'],sata:['DISK'],usb:['DISK'],
  sector:['DISK'],readonly:['DISK'],critical:['DISK'],
};
export function symptomParts(q:string, topic?:string):Part[] {
  const parts=new Set<Part>(topics[topic??'']??[]);
  if (/islemci|cpu|ryzen/.test(q)) parts.add('CPU');
  if (/ekran kart|gpu|goruntu|monitor|siyah ekran/.test(q)) parts.add('GPU');
  if (/\bram|bellek|xmp|memtest/.test(q)) parts.add('RAM');
  if (/ssd|nvme|disk|hdd/.test(q)) parts.add('DISK');
  if (!parts.size && /isin|sicak|sogut|derece/.test(q)) return ['CPU','GPU'];
  return parts.size?[...parts]:['CPU','GPU','RAM','DISK'];
}

export function symptomEvidence(ctx:DiagnosticContext,parts:Part[],minutes:TelemetrySummary[],
  events:HardwareErrorEvent[],end:number,alreadyThermal:boolean,includeCrash:boolean,skipCurrent:boolean) {
  const lines:string[]=[];
  const s=ctx.latestSnapshot;
  const age=end-Date.parse(s?.timestampIso??'');
  const current:string[]=[];
  const put=(label:string,value:number|null|undefined,unit:string)=>{
    if(value!=null && Number.isFinite(value)) current.push(label+' '+(unit==='%'?'%'+value:value+unit));
  };
  if(parts.includes('CPU')) {
    put('İşlemci',s?.cpuTempC,'°C');
    put('işlemci yükü',s?.cpuUsagePct,'%');
  }
  if(parts.includes('GPU')) {
    put('Ekran kartı',s?.gpuTempC,'°C');
    put('grafik yükü',s?.gpuLoadPct,'%');
    put('güç',s?.gpuPowerW,' W');
  }
  if(parts.includes('RAM')) put(parts.length===1?'Son ölçümde RAM kullanımı':'RAM kullanımı',s?.ramUsagePct,'%');
  if(parts.includes('DISK')) put('En dolu disk bölümü',s?.diskMaxUsagePct,'%');
  if(!skipCurrent) {
    const prefix=age>=0 && age<=60000?(parts.length===1 && parts[0]==='RAM'?'':'Güncel ölçüm — '):
      'Son kayıt ('+new Date(s?.timestampIso??'').toLocaleString('tr-TR')+', canlı veri yok) — ';
    lines.push(s && current.length ? prefix+current.join(', ')+'.':'Bu belirti için güncel sensör verisi yok.');
  }
  const rows=minutes.filter(m=>Date.parse(m.windowEndIso)<=end && Date.parse(m.windowEndIso)>end-7*86400000);
  const heat=heatPatterns(rows,end).filter(h=>parts.includes(h.key));
  const history=alreadyThermal?[]:heat.map(h=>h.text);
  if(parts.includes('RAM')){
    const peak=rows.reduce((v,m)=>Math.max(v,m.ramMax??-1),-1);
    history.push(peak<0?'RAM ölçümü yok.':'En yüksek RAM kullanımı %'+peak+'. Kullanım oranı bellek kararlılığını ölçmez.');
  }
  if(parts.includes('DISK')){
    const peak=rows.reduce((v,m)=>Math.max(v,m.diskReadAvg??-1),-1);
    history.push(peak<0?'Disk okuma ölçümü yok.':'En yüksek bir dakikalık ortalama okuma hızı '+Number(peak.toFixed(1))+' MB/sn. Bu değer tek bir diskin erişilebilirliğini göstermez.');
  }
  if(history.length) lines.push('Son 7 gün — '+history.join(' '));
  // Pair IDs with providers. Never treat an unrelated event with the same ID as evidence.
  const relevant=events.filter(({source,eventId:id})=>
    (parts.includes('GPU') && ((/^display$/i.test(source)&&id===4101)||
      (/^nvlddmkm$/i.test(source)&&[13,14,153].includes(id)))) ||
    (parts.includes('RAM') && /^(microsoft-windows-)?resource-exhaustion-detector$/i.test(source)&&id===2004) ||
    (parts.includes('DISK') && ((/^disk$/i.test(source)&&[7,11,51,52,153].includes(id))||
      (/^(storahci|stornvme|iastor\w*|uaspstor)$/i.test(source)&&[129,153].includes(id)))) ||
    (/^(microsoft-windows-)?whea-logger$/i.test(source)&&[17,18,19,47].includes(id)));
  const crashes=includeCrash?crashRecords(events):[];
  const hits=[...relevant,...crashes];
  lines.push('Windows kayıtları (son 7 gün) — '+(hits.length?
    hits.length+' incelenebilir olay. '+[...new Set(hits.map(e=>e.source+' '+e.eventId))].slice(0,4).join(', ')+
    '. Aynı dönemde görülmeleri ortak bir nedeni kanıtlamaz.':
    'Uygulamaya ulaşan kayıtlarda bu belirtiyle eşleşen hata bulamadım.'));
  const alerts=ctx.activeAlerts.filter(a=>parts.some(p=>p===a.component));
  if(alerts.length) lines.push('Son uyarılar — '+[...new Set(alerts.map(a=>a.title))].slice(0,3).join(', ')+'.');
  if(hits.length) lines.push('Önce sorunun yaşandığı saati Windows’taki olay saatleriyle karşılaştır.');
  const repeated=heat.filter(h=>h.repeated>=3);
  if(!alreadyThermal && repeated.length) lines.push(repeated.map(h=>h.name).join(' ve ')+' için yüksek sıcaklık en az üç gün tekrarlanmış. Yük azaldığında sıcaklığın düşüp düşmediğini kontrol et.');
  const facts=[...heat.map(h=>h.text),...history.filter(line=>!heat.some(h=>h.text===line)),
    'Son 7 günün ilgili Windows kayıtları: '+hits.length+'. '+[...new Set(hits.map(e=>e.source+' '+e.eventId))].slice(0,5).join(', ')];
  return {facts,text:lines.join('\n'), relevant, hasEvents:hits.length>0, repeated:repeated.length>0};
}
