import { personalProfile } from './personal-profile';
import { componentModels } from './component-model';
import { thermalTransfer } from './thermal-transfer';
import { pcForecast, incidentPatterns } from './pc-forecast';
import { compareCooling, CoolingPoint } from './cooling-profile';
import { driveModel, valid } from './drive-inference';
import type { Diagnostic, Drive } from '../telemetry/entities/diagnostic.entity';
import type { HardwareErrorEvent } from '../telemetry/entities/hardware-error-event.entity';
import type { TelemetrySummary } from '../telemetry/entities/telemetry-summary.entity';

const HOUR = 3600000, DAY = 24*HOUR;
type Point = CoolingPoint & {time:number};
type Part = 'CPU'|'RAM'|'GPU'|'DISK';
interface Input {
  host:string; end:number; summaries:TelemetrySummary[]; reports:Diagnostic[]; events:HardwareErrorEvent[];
  windows:{host:string;endMs:number;points:CoolingPoint[]}[];
  devices:Record<'CPU'|'GPU',string|null>;
}

function median(xs:number[]) {
  const s = [...xs].sort((a,b)=>a-b);
  return (s[Math.floor(s.length/2)]+s[Math.floor((s.length-1)/2)])/2;
}

// A different question from compareCooling: is power itself higher at similar load?
function powerTrend(points:Point[], end:number) {
  const recent = points.filter(p=>p.time>end-30*60000).slice(-3);
  if (recent.length<3 || recent.some(p=>Math.abs(p.load-recent[2].load)>8)) return null;
  const days = new Map<number,number[]>();
  for (const p of points) {
    if (p.time>end-DAY || p.time<end-31*DAY || Math.abs(p.load-recent[2].load)>8) continue;
    const day = Math.floor(p.time/DAY);
    if (!days.has(day)) days.set(day,[]);
    days.get(day)!.push(p.watts);
  }
  const base = [...days.values()].filter(x=>x.length>=2).map(median);
  if (base.length<5) return null;
  const ref = median(base);
  const limit = ref + Math.max(10,ref*.2,4.45*median(base.map(x=>Math.abs(x-ref))));
  return {high:recent.every(p=>p.watts>limit),ref,watts:median(recent.map(p=>p.watts)),days:base.length};
}

function rising(previous:Drive,d:Drive) {
  const keys = ['mediaErrors','reads','writes','smart5','smart197','smart198'] as const;
  return keys.some(k=>valid(previous[k]) && valid(d[k]) && d[k]!>previous[k]!) ||
    ['5','187','197','198'].some(k=>valid(previous.ata?.[k]) && valid(d.ata?.[k]) && d.ata![k]>previous.ata![k]);
}

export function personalFusion(input:Input) {
  const {host,end,devices} = input;
  const summaries = input.summaries.filter(s=>s.host===host && Date.parse(s.windowEndIso)<=end);
  const profile = personalProfile(summaries,end);
  const models = componentModels(summaries,host,end);
  const thermal = thermalTransfer(summaries,host,end);
  const unexpected = (part:Part)=>models.some(m=>m.part===part && m.high);
  const recentHour = summaries.some(s=>s.windowType==='1h' && (s.observedMinutes??0)>=20 &&
    Date.parse(s.windowEndIso)>=end-2*HOUR && Date.parse(s.windowStartIso)%HOUR===0 && s.deviceWindowKey && s.underLoadSampleCount!=null);
  const high = (name:string)=>recentHour && profile.metrics.some(m=>m.name===name && m.high);
  const events = input.events.filter(e=>{
    const time = Number(e.occurredAtMs??Date.parse(e.occurredAtIso));
    return e.host===host && time<=end && time>end-DAY;
  });
  const count = (source:RegExp,ids:number[])=>events.filter(e=>source.test(e.source) && ids.includes(e.eventId)).length;
  const storage = count(/^(disk|storahci|stornvme|iastor\w*|(?:microsoft-windows-)?ntfs)$/i,[7,11,51,55,129,153,157]);
  const display = count(/^(display|nvlddmkm|amdkmdag|amdwddmg|igfx)$/i,[4101,13,14,153]);
  const memory = count(/^(?:microsoft-windows-)?resource-exhaustion-detector$/i,[2004]);
  const whea = count(/^(?:microsoft-windows-)?whea-logger$/i,[1,17,18,19,20,46,47]);
  const shutdown = count(/^(?:microsoft-windows-)?kernel-power$/i,[41]);
  const findings:{component:Part;text:string;warning:boolean;device?:string}[] = [];
  const points = input.windows.filter(w=>w.host===host && Number(w.endMs)<=end)
    .flatMap(w=>w.points.map(p=>({...p,time:Number(w.endMs)}))).sort((a,b)=>a.time-b.time);
  for (const part of ['CPU','GPU'] as const) {
    const name = part==='CPU'?'İşlemci':'Ekran kartı';
    const same = points.filter(p=>p.part===part && p.device===devices[part]);
    const last = same.at(-1);
    const fresh = last && last.time>end-30*60000;
    const cooling = compareCooling(same,part,devices[part],end);
    const power = powerTrend(same,end);
    const heat = !!fresh && cooling.status==='warning';
    const load = high(part==='CPU'?'İşlemci':'GPU') || (part==='GPU' && high('VRAM'));
    const related = part==='GPU' ? display>0 : whea>0;
    const warning = !!(unexpected(part) && (related || power?.high || heat) || heat && (power?.high || related) ||
      power?.high && related || part==='GPU' && load && display>0);
    const lines = [name, fresh && last ? 'Son uygun ölçüm '+last.temp+' °C ve '+last.watts+' W.' :
      'Son 30 dakikada kararlı yükte eşleşen sıcaklık ve güç kaydı yok.'];
    if (fresh) lines.push(cooling.text);
    if (power) lines.push('Benzer yükte '+power.days+' günlük güç ortancası '+power.ref+' W, son ölçümlerin ortancası '+power.watts+' W.'+
      (power.high?' Güç artışı üç ölçümde sürdü.':''));
    if (warning) lines.push('Soğutmayı, çalışan uygulamaları ve ilgili Windows kayıtlarını kontrol et.');
    findings.push({component:part,text:lines.join(' '),warning});
  }
  const ram = high('RAM') || unexpected('RAM');
  findings.push({component:'RAM',warning:ram && memory>0,text:ram ?
    'RAM kullanımı kişisel beklentinin üzerinde.'+(memory?' Windows da bellek yetersizliği kaydetti. En çok bellek kullanan uygulamaları kontrol et. Bu durum fiziksel RAM arızasını kanıtlamaz.':'') :
    profile.metrics.some(m=>m.name==='RAM') && recentHour ? 'Son uygun saatte RAM kişisel sınırı aşmadı.' : 'RAM karşılaştırması için güncel ve geçmiş ölçümler gerekiyor.'});

  const rows = input.reports.filter(r=>r.host===host && Number(r.time)<=end)
    .sort((a,b)=>Number(a.time)-Number(b.time));
  const latest = rows.at(-1);
  const disks = latest && Number(latest.time)>end-30*60000 ? latest.data.disks : [];
  if (!disks.length) findings.push({component:'DISK',warning:false,text:'Son 30 dakikada disk tanılama kaydı yok.'});
  for (const d of disks) {
    const stamp = Number(latest!.time);
    const past = rows.flatMap(row=>{
      const time = Number(row.time);
      if (time>=stamp || time<stamp-8*DAY) return [];
      const drive = row.data.disks.find(v=>d.key && v.key===d.key && v.model===d.model && v.source===d.source);
      return drive ? [{time,drive}] : [];
    });
    const previous = past.at(-1);
    const increase = !!previous && previous.time>=stamp-DAY && rising(previous.drive,d);
    const model = driveModel(d,past,stamp);
    const flagged = model && (model.errorGrowth || model.health);
    const direct = !!d.critical || ['Warning','Unhealthy'].includes(d.health) || increase ||
      [d.mediaErrors,d.reads,d.writes,d.ata?.['187'],d.smart197,d.smart198].some(n=>valid(n)&&n>0) ||
      (valid(d.wear) && d.wear>=90);
    // Host-wide events never identify a particular disk on their own.
    const warning = !!(increase && (storage || flagged) ||
      flagged && storage && (high('Disk aktarımı') || direct));
    const lines = [d.model+'.'];
    if (valid(d.temperature)) lines.push('Disk sıcaklığı '+d.temperature+' °C.');
    if (increase) lines.push('Önceki ölçüme göre disk hata sayacı arttı.');
    else if (!previous || previous.time<stamp-DAY) lines.push('Sayaç değişimi için önceki güncel ölçüm bekleniyor.');
    if (direct) lines.push('Disk sağlık göstergelerini ve yedeğini kontrol et.');
    if (!model) lines.push('Bu ölçümde disk modeli için yeterli uyumlu veri yok.');
    else if (!flagged) lines.push(model.type+' modeli ek sinyal vermedi.');
    else lines.push(model.type==='SATA'?'SATA modeli gelecek yedi gün için inceleme öneriyor.':
      'NVMe modeli sonraki ölçümde '+[model.errorGrowth?'hata sayısında artış':'',model.health?'sağlık testi sorunu':''].filter(Boolean).join(' ve ')+' olabileceğine işaret ediyor. Süre bilinmiyor.');
    if (storage) lines.push('Windows depolama olayının hangi diske ait olduğu doğrulanmadı.');
    if (warning) lines.push('Önemli dosyalarını yedekle ve üretici tanılama aracını çalıştır.');
    findings.push({component:'DISK',device:d.key??undefined,text:lines.join(' '),warning});
  }
  const context = 'Son 24 saatte kaydedilen Windows olayları — depolama '+storage+', görüntü '+display+
    ', bellek yetersizliği '+memory+', donanım (WHEA) '+whea+', beklenmedik güç kesintisi veya yeniden başlatma (41) '+shutdown+
    '. WHEA ve 41 kodu tek başına sorumlu parçayı göstermez.';
  // Keep server scores out of PC notifications. The profile exposes research status only.
  const joint=thermal.results.find(r=>r.key==='ALL'||r.key==='CPU_GPU');
  const missing=thermal.results.filter(r=>r.key!=='ALL' && r.status==='missing').map(r=>r.key);
  const observation=[
    missing.length?'Sıcaklık karşılaştırması için yeterli sensör geçmişi yok ('+missing.join(', ')+').':'',
    joint?.status==='shadow'?(joint.key==='CPU_GPU'?'İşlemci ve ekran kartı':'Üç parça')+
      ' için son tamamlanan saatin sıcaklıkları kişisel geçmişle karşılaştırıldı. '+
      (joint.key==='CPU_GPU'?'Bu model bağımsız testte olay yakalayamadığı için yalnızca izleniyor.':
       joint.high?'Deneysel model farklı bir örüntü buldu. Bu sonuç arıza tanısı değildir.':
        'Deneysel model tek başına alarm üretmez.'):''
  ].filter(Boolean).join(' ');
  const local = pcForecast(summaries,host,end,points,devices);
  const sequences=incidentPatterns(input.events,host,end);
  const matches=sequences.repeated.filter(p=>p.recent).slice(0,2)
    .map(p=>p.sequence+' dizisinden sonraki 24 saatte geçmişte '+p.followed+' kez mavi ekran kaydedildi. Nedeni doğrulanmadı.');
  const text = [context,local.text,...matches,observation,...models.map(m=>m.text),...findings.map(f=>(f.warning?'Birlikte incele · ':'')+f.text),
    'Bu değerlendirme deneysel. Ölçüm eksikliği veya uyarı olmaması arıza olmayacağını garanti etmez.'].join('\n');
  return {profile,models,local,sequences,thermal,findings,context,text,warning:findings.some(f=>f.warning)};
}
