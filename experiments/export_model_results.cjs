// Publish aggregate metrics only. Never publish raw telemetry or machine IDs.
const fs=require('node:fs'), path=require('node:path'),assert=require('node:assert/strict');
const read=file=>JSON.parse(fs.readFileSync(path.join(__dirname,'results',file+'.json'),'utf8').replace(/^\uFEFF/,''));
const groups=[];
function group(title,note,rows){
  for(const [label,hits,total,fp] of rows){
    assert(label && [hits,total,fp].every(Number.isInteger) && hits>=0 && hits<=total && total>0 && fp>=0);
  }
  groups.push({title,note,rows});
}
const names={logit:'Lojistik regresyon',trees:'Gradyan artırma',logistic:'Lojistik regresyon',boosting:'Gradyan artırma',extra_trees:'Extra Trees'};
const first=read('pc_events/metrics'),extra=read('pc_events/extra'),budget=read('pc_events/budget');
const line=(label,m)=>[label,m.hits,m.events,m.false];
for(const [key,title] of Object.entries({ct:'CPU sıcaklığı · 85 °C',gt:'GPU sıcaklığı · 80 °C',ram:'RAM kullanımı · %90'})){
  const rows=[];
  for(const [id,label,r] of [['first','İlk test',first[key]],['extra','Ek 24 gün',extra[key]]]){
    rows.push(line(label+' · Basit kural',r.baseline),line(label+' · '+names[first[key].model],r.test),
      line(label+' · Sıkı eşik',budget[key][id].conservative));
  }
  group(title,'Kişisel PC kayıtlarında 10–70 saniye sonraki eşik aşımı ölçüldü. Aynı cihazların farklı günleri kullanıldı. Olay sayısı fiziksel arıza sayısını göstermez.',rows);
}
const sim=read('benchmark_results');
group('Benzetim · 5 senaryo','600 örneğin 143’ü belirti içeriyor. F1 ve erken uyarı süresi yalnızca bu benzetim için geçerlidir.',
  Object.entries(sim.metrics).map(([name,m],i)=>[
    ['Statik eşik','Isolation Forest','Hibrit'][i]+' · F1 '+String(m.f1_score).replace('.',',')+' · '+String(sim.avg_early_warning_lead_sec[name]).replace('.',',')+' sn',
    m.tp,m.tp+m.fn,m.fp]));
const methods={rule:'SMART kuralı',ml:'Makine öğrenmesi',hybrid:'Hibrit'};
const hdd=read('ssd_ml/hdd_comparison').all;
group('HDD · 7 günlük arıza','Backblaze 2014 testinde sabit eşikler kullanıldı. Sonucu bilinmeyen takipler başarı hesabına katılmadı.',
  Object.entries(methods).map(([k,l])=>[l,hdd[k].tp,hdd[k].tp+hdd[k].fn,hdd[k].fp]));
const sata=read('ssd_ml/transfer/test');
group('SATA SSD · 7 günlük arıza','Backblaze testinde yanlış alarmlar disk-gün olarak sayıldı. Aynı disk birden çok gün uyarı verebilir.',
  [['local','rule','Kural'],['local','hybrid','Yerel hibrit'],['transfer','hybrid','Alibaba destekli hibrit']].map(([v,k,l])=>{
    const m=sata[v].overall;return [l,m[k].hit_drives,m.failures,m[k].false_days];
  }));
const nvme=read('ssd_ml/transfer/nvme').metrics;
for(const [id,title] of [['errors','Ortam hatası artışı'],['health','Sağlık testi başarısızlığı']]){
  group('NVMe · '+title,'Sonraki SMART raporunda hedefle eşleşmeyen uyarılar yanlış alarm sütununda gösterilir. Raporlar arasındaki süre sabit değildir.',
    Object.entries(methods).map(([k,l])=>{const m=nvme[id][k];return [l,m.hits,m.hits+m.missed,m.unmatched]}));
}
const ram=read('components/ram_spatial');
group('RAM · Adres ve banka analizi','SmartMem sunucu verisi. İki test grubunda 52 arıza var. Doğrulamada Extra Trees seçildi. Lojistik regresyonun avantajı testten sonra görüldü.',
  Object.entries({weekly:'Haftalık model',time_logit:'Günlük lojistik regresyon',spatial_logit:'Adresli lojistik regresyon',spatial_trees:'Adresli Extra Trees'}).map(([k,l])=>{
    const a=ram.original[k],b=ram.additional[k];return [l,a.caught+b.caught,a.events+b.events,a.false+b.false];
  }));
for(const [k,title] of [['cpu_cache','CPU · Önbellek hatası'],['gpu_logs','GPU · Xid 48'],['gpu_sensors','GPU · Sıcaklık ve güç']]){
  const r=read('components/v2/'+k);
  group(title,'Süper bilgisayar kayıtları. Eşikler doğrulama dönemindeki yanlış alarm bütçesine göre seçildi. Bu oranlar PC’ye aktarılamaz.',
    [[r.selected,'test','%0,5'],[r.selected5,'test5','%5']].map(([model,key,rate])=>{
      const m=r.models[model][key];return [names[model]+' · '+rate,m.caught,m.events,m.false_alerts];
    }));
}
group('Marconi100 · Birleşik sıcaklık','Eğitimde görülmeyen 15 sunucuda bir saat içindeki kritik sistem olayı araştırıldı. Tek bir parçanın arızası doğrulanmadı.',
  Object.entries(read('components/v2/external')).map(([k,r])=>[k==='ALL'?'CPU + GPU + RAM':'CPU + GPU',r.test.caught,r.test.events,r.test.false_alerts]));
group('Oyun · Kare süresi','120 Hz için 8,33 ms sınırının 0,25–1,25 saniye sonra aşılması araştırıldı. Ölçüm araçlarının örnekleme hızları farklıdır.',
  Object.entries(read('pc_events/games')).flatMap(([k,r])=>{const label=k==='mangohud'?'MangoHud':'FrameView';return [line(label+' · Kural',r.baseline),line(label+' · '+names[r.model],r.test)];}));
const {compareCooling}=require('../backend/dist/analysis/cooling-profile');
const end=Date.UTC(2026,11,22,14),day=86400000;
const trace=[[65,1500],[68,1550],[72,1700],[78,1900]].flatMap(([temp,rpm],week)=>
  Array.from({length:14},(_,i)=>({part:'GPU',device:'demo',watts:150,load:85,
    temp,rpm,control:null,time:end-(27-week*7-Math.floor(i/2))*day-(i%2)*300000})));
const demo=compareCooling(trace,'GPU','demo',end);
assert(demo.heat && demo.monthDelta===13);
fs.writeFileSync(path.join(__dirname,'../backend/public/model-results.json'),JSON.stringify({groups,demo},null,2)+'\n');
console.log(groups.length,'experiments');
