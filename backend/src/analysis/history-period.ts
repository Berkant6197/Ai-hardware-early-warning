const MINUTE=60_000, HOUR=60*MINUTE, DAY=24*HOUR;
export type Period={start:number;end:number;label:string};
export type HistoryRequest={periods:Period[];error?:string;split?:number};
const months='ocak subat mart nisan mayis haziran temmuz agustos eylul ekim kasim aralik'.split(' ');
const numbers:Record<string,number>={bir:1,iki:2,uc:3,dort:4,bes:5,alti:6,yedi:7,sekiz:8,dokuz:9,on:10,ondort:14,onbes:15,yirmi:20,otuz:30,altmis:60,doksan:90};
const invalid=(error:string):HistoryRequest=>({periods:[],error});
export function parseHistoryPeriod(q:string,now=Date.now()):HistoryRequest|undefined{
  const end=Math.floor(now/MINUTE)*MINUTE;
  const d=new Date(end),y=d.getFullYear(),m=d.getMonth(),date=d.getDate();
  const local=(month:number,day=1,year=y)=>new Date(year,month,day).getTime();
  const today=local(m,date);
  const compare=/karsilastir|kiyas|gore\b|fark|degisim|degisti|artti|azaldi/.test(q);
  function range(start:number,stop:number,label:string):HistoryRequest{
    if(!Number.isFinite(start)||!Number.isFinite(stop)||start>=stop||start>=end)return invalid('Tarih aralığını kontrol et. Başlangıç, bitişten ve şu andan önce olmalı.');
    if(start<end-365*DAY-HOUR)return invalid('Saatlik ve günlük ölçüm arşivi en fazla 365 gün. Bu sınır içinde bir aralık seç.');
    return {periods:[{start,end:Math.min(end,stop),label}]};
  }
  const dates=[...q.matchAll(/\b(\d{4})-(\d\d?)-(\d\d?)\b|\b(\d\d?)[./-](\d\d?)[./-](\d{4})\b/g)];
  if(dates.length){
    const stamps=dates.map(a=>{
      const year=+(a[1]||a[6]),month=+(a[2]||a[5])-1,n=+(a[3]||a[4]);
      const value=new Date(year,month,n);
      return value.getMonth()===month && value.getDate()===n?value.getTime():NaN;
    });
    const last=new Date(stamps[1]??stamps[0]);
    return range(stamps[0],/beri|itibaren/.test(q)?end:last.setDate(last.getDate()+1),'Seçilen dönem');
  }
  const named=[...q.matchAll(new RegExp('\\b(?:(\\d{1,2})\\s+)?('+months.join('|')+")(?:\\s+(20\\d\\d))?\\b",'g'))];
  if(named.length){
    const spans=named.map(a=>{
      const month=months.indexOf(a[2]),year=Number(a[3]??(month>m?y-1:y)),n=Number(a[1]??1);
      const start=local(month,n,year);
      return {start:new Date(start).getMonth()===month?start:NaN,end:a[1]?local(month,n+1,year):local(month+1,1,year),label:a[0]};
    });
    if(spans.length===2 && (compare||/\bile\b/.test(q)) && !/arasi/.test(q)){
      if(spans.some(s=>range(s.start,s.end,s.label).error))return invalid('İki tarihi de son 365 gün içinde seç.');
      return {periods:spans.map(s=>({...s,end:Math.min(end,s.end)}))};
    }
    const first=spans[0],last=spans.at(-1)!;
    const short=q.match(/(\d{1,2})\s*[-–]\s*(\d{1,2})\s+[a-z]/);
    if(short && (+short[1]<1 || +short[1]>+short[2]))return invalid('Başlangıç ve bitiş günlerini kontrol et.');
    return range(short?first.start-(+short[2]- +short[1])*DAY:first.start,/beri|itibaren/.test(q)?end:last.end,'Seçilen dönem');
  }
  if(/gecen ay|onceki ay|bu ay/.test(q)){
    if((compare || /bu ay/.test(q)) && /gecen ay|onceki ay/.test(q) && !/gecen ayin|onceki ayin/.test(q)){
      return {periods:[{label:'Geçen ay',start:local(m-1),end:local(m)},{label:'Bu ay',start:local(m),end}]};
    }
    return /bu ay/.test(q)?range(local(m),end,'Bu ay'):range(local(m-1),local(m),'Geçen ay');
  }
  if(/\bdun\b/.test(q))return range(today-DAY,today,'Dün');
  if(/\bbugun/.test(q))return range(today,end,'Bugün');
  if(/gecen hafta|onceki hafta/.test(q)){
    const monday=today-((d.getDay()+6)%7)*DAY;
    return range(monday-7*DAY,monday,'Geçen hafta');
  }
  if(/tum gecmis|kurdugumdan beri|ilk kayittan/.test(q))return range(end-365*DAY,end,'Mevcut arşiv');
  const normalized=q.replace(/on (dort|bes)/g,'on$1');
  const duration=normalized.match(new RegExp('\\b(\\d+|'+Object.keys(numbers).join('|')+')\\s*(dakika|saat|gun|hafta|ay|yil)(?:lik|luk|dir|dur|tir|tur|da|de|den|dan|u|un|in|i|te|ta|daki|deki|dur|luk|le|la)?\\b'));
  const unit=duration?.[2]??normalized.match(/\bson (ay|yil|saat|gun)\b/)?.[1]??(/\baylik\b/.test(q)?'ay':undefined);
  if(!unit)return;
  const count=duration?(numbers[duration[1]]??Number(duration[1])):1;
  const size:Record<string,number>={dakika:MINUTE,saat:HOUR,gun:DAY,hafta:7*DAY,ay:30*DAY,yil:365*DAY};
  const span=unit==='ay' && count===12?365*DAY:count*size[unit];
  if(!Number.isFinite(span)||span<=0||span>365*DAY)return invalid('Bir dakika ile 365 gün arasında bir süre seç.');
  if(span===7*DAY && !compare && !/once\b/.test(q))return; // existing detailed seven-day analysis
  const name=unit==='ay'||unit==='hafta'||unit==='yil'||unit==='gun'?span/DAY+' gün':count+' '+unit;
  if(/\bonce\b/.test(q) && !compare)return span<DAY?range(end-span,end-span+MINUTE,'Seçilen dakika'):range(today-span,today-span+DAY,'Seçilen gün');
  if(/onceki\s+(\d+|bir|iki|uc|ayni)|onceki donem|bir onceki donem/.test(q) && compare){
    if(2*span>365*DAY)return invalid('İki dönemin toplamı 365 günü aşmamalı.');
    return {periods:[{label:'Önceki '+name,start:end-2*span,end:end-span},{label:'Son '+name,start:end-span,end}]};
  }
  const request=range(end-span,end,'Son '+name);
  if(request.error)return request;
  if(span>=14*DAY || compare){
    const half=Math.floor(span/2/HOUR)*HOUR;
    if(half>0)request.split=end-half;
  }
  return request;
}
