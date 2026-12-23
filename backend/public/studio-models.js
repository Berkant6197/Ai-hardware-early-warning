const fmt=new Intl.NumberFormat('tr-TR',{maximumFractionDigits:2});
const num=v=>Number.isFinite(v)?fmt.format(v):'—';
const node=(tag,text,cls)=>{
  const el=document.createElement(tag);
  if(cls) el.className=cls;
  if(text!=null) el.textContent=text;
  return el;
};
function panel(title,detail){
  const p=node('section',null,'panel');
  p.append(node('h2',title));
  if(detail) p.append(node('p',detail,'model-note'));
  return p;
}
function table(headers,rows){
  const box=node('div',null,'model-table'),t=node('table');
  const head=t.createTHead().insertRow();
  for(const h of headers) head.append(node('th',h));
  const body=t.createTBody();
  for(const row of rows){
    const tr=body.insertRow();
    for(const value of row){
      const td=tr.insertCell();
      if(value instanceof Node) td.append(value);
      else td.textContent=value;
    }
  }
  box.append(t);
  return box;
}
function coolingTable(data){
  return table(['Dönem','Uygun gün','Güç','Sıcaklık','Fan devri'],
    data.map((w,i)=>[i===3?'Son hafta':(i+1)+'. hafta',num(w.days),
      w.watts==null?'—':num(w.watts)+' W',w.temp==null?'—':num(w.temp)+' °C',
      w.rpm==null?'—':num(w.rpm)+' dev/dk']));
}
function showResults(pane,groups){
  const forum=panel('Asistan hangi soruya hangi vakayı getiriyor?',
    '161 forum başlığının 119’u eğitimde kullanıldı. Testte 32 belirti ve 10 konu dışı soru vardı. Bu deney, arızadan önce uyarı verme becerisini ölçmüyor.');
  forum.append(table(['Yöntem','Doğru konu','İlgisiz soruya vaka önerisi'],[
    ['Önceki kurallar','7 / 32','0 / 10'],['Yalnız metin modeli','32 / 32','4 / 10'],
    ['Kurallar ve kontrollü model','30 / 32','0 / 10']]),
    node('p','Birleşik sistem iki soruda çekimser kaldı. Başlıklar aynı forumdan seçildi. Başka kullanıcı gruplarında sonuç değişebilir.','model-note'));
  pane.append(forum);
  const box=panel('Model karşılaştırması','Test arşivinden bir deney seç. Her satır aynı hedefi ve test grubunu kullanan yöntemlerle karşılaştırılır.');
  const select=node('select');
  select.setAttribute('aria-label','Deney seç');
  for(const g of groups) select.add(new Option(g.title));
  const detail=node('p'),results=node('div');
  const draw=()=>{
    const g=groups[select.selectedIndex];
    detail.textContent=g.note;
    results.replaceChildren(table(['Yöntem','Yakalanan / toplam','Yakalama oranı','Yanlış alarm'],
      g.rows.map(([label,hits,total,fp])=>{
        const span=node('span'),bar=node('meter');
        bar.max=total;bar.value=hits;bar.setAttribute('aria-label',label+' yakalama oranı');
        span.append(bar,'%'+num(100*hits/total));
        return [label,num(hits)+' / '+num(total),span,num(fp)];
      })));
  };
  select.onchange=draw;
  box.append(select,detail,results,node('p','Buradaki sonuçlar geçmiş deneylere aittir. Deney seçimi canlı alarmları değiştirmez.','model-note'));
  pane.append(box);draw();
}
function showDemo(pane,demo){
  const card=panel('Ekran kartı soğutması · Kontrollü benzetim',
    'Bu örnek cihazının ölçümü değildir. Dört hafta boyunca yük %85, güç 150 W olarak sabit tutuldu.');
  card.append(node('strong','65 °C → 78 °C  ·  +13 °C','model-number'),coolingTable(demo.weeks),
    node('p','Fan daha hızlı dönerken aynı güçte sıcaklık yükseldi. Sistem, 86 °C kritik eşiğine ulaşmadan bu değişimi fark etti.'));
  const details=node('details');
  details.append(node('summary','Analiz motorunun yanıtını göster'),node('p',demo.text));
  card.append(details);
  pane.append(card);
}
function renderLive(pane,profile,cooling,outcome,fresh){
  const fusion=profile?.fusion;
  const grid=node('div',null,'model-grid');
  const status=node('div',null,'model-live');
  status.append(node('h2','Bir dakika sonrası'),node('span',fresh?'Son değerlendirme · '+new Date().toLocaleTimeString('tr-TR'):'Güncel ölçüm bekleniyor','model-note'));
  const blocks=[status,grid];
  for(const [part,title] of [['CPU','İşlemci sıcaklığı'],['GPU','Ekran kartı sıcaklığı'],['RAM','Bellek kullanımı']]){
    const m=fusion?.models?.find(x=>x.part===part);
    const card=panel(title,'Kişisel doğrusal regresyon · Ridge');
    const ready=fresh && m?.enabled && Number.isFinite(m.forecast);
    const unit=part==='RAM'?' puan':' °C';
    card.append(node('strong',ready?(part==='RAM'?'%'+num(m.forecast):num(m.forecast)+unit):'—','model-number'),
      node('span',!fresh?'Güncel veri yok':!m?.n?'Öğreniyor':ready?'Tahmin etkin':'Son ölçüm daha güvenilir','model-status'+(ready?'':' pending')));
    if(m?.n) card.append(node('p',num(m.n)+' örnek. Doğrulama hatası modelde '+num(m.mae)+unit+', son ölçümde '+num(m.baseline)+unit+'.','model-note'));
    grid.append(card);
  }
  blocks.push(node('p','Hata, tahmin ile ölçüm arasındaki ortalama mutlak farktır. Model son ölçümden daha iyi sonuç vermezse tahmini gösterilmez.','model-note'));
  const trend=panel('Soğutma geçmişi','Yalnızca aynı cihazda, benzer güç ve yükte kaydedilen kararlı ölçümler karşılaştırılır.');
  for(const p of cooling??[]){
    trend.append(node('p',p.text));
    if(p.weeks?.length) trend.append(coolingTable(p.weeks));
  }
  if(!cooling?.length) trend.append(node('p','Henüz karşılaştırılabilir kayıt yok.'));
  const link=node('a','Soğutma değişimini asistana sor','button quiet');
  link.href='#asistan?question='+encodeURIComponent('Ekran kartım son 4 haftada aynı güçte daha mı sıcak çalışıyor? Fan devri nasıl değişti?');
  trend.append(link);
  blocks.push(trend);
  if(fusion?.local?.forecasts){
    const peaks=panel('Kişisel tepe tahminleri','Benzer geçmiş saatler, ortanca ve son ölçüm geçmiş hatalarına göre karşılaştırılır. Eksik saatler sıfır kabul edilmez.');
    const methods={learning:'Veri bekleniyor',last:'Son ölçüm',neighbors:'Benzer saatler',median:'Ortanca'};
    peaks.append(table(['Bileşen','Süre','Yöntem','Tahmini tepe'],fusion.local.forecasts.map(f=>[
      f.part,f.hours===168?'7 gün':f.hours+' saat',methods[f.method]??'—',
      !fresh||f.peak==null?'—':f.part==='RAM'?'%'+num(f.peak):num(f.peak)+' °C'])));
    blocks.push(peaks);
  }
  const drive=panel('Disk sağlığı · SATA ve NVMe','SMART sayaçları, önceki ölçümler ve Windows olayları birlikte değerlendirilir.');
  const disks=fusion?.findings?.filter(f=>f.component==='DISK')??[];
  for(const d of disks) drive.append(node('p',d.text));
  if(!disks.length) drive.append(node('p','Güncel disk raporu yok.'));
  blocks.push(drive);
  const extras=panel('Uyarı takibi');
  if(outcome?.counts){
    const c=outcome.counts;
    extras.append(node('p',c.hit+' hedef görüldü, '+c.miss+' hedef görülmedi, '+c.pending+' takip sürüyor. '+c.unknown+' takipte ölçüm eksik.'));
  }
  extras.append(node('p','Hedefler ölçüm eşiklerini ifade eder. Tek başına bir eşik geçişi fiziksel arızayı kanıtlamaz.','model-note'));
  if(fusion?.thermal?.results){
    const labels={CPU:'İşlemci',GPU:'Ekran kartı',RAM:'Bellek',ALL:'Üç bileşen',CPU_GPU:'İşlemci ve ekran kartı'};
    const desc={shadow:'Yalnızca gözlem',unvalidated:'Doğrulanamadı',missing:'Veri yetersiz'};
    const details=node('details');
    details.append(node('summary','Deneysel sıcaklık modelleri'),node('p','Marconi100 modelleri bildirim göndermez. RAM sıcaklık sensörü yoksa CPU ve GPU birlikte değerlendirilebilir.'),
      table(['Girdi','Durum'],fusion.thermal.results.map(r=>[labels[r.key],desc[r.status]])));
    extras.append(details);
  }
  pane.replaceChildren(...blocks,extras);
}
export function mount(root,ctx){
  const view=node('div',null,'model-view');
  const heading=node('div',null,'page-heading');
  heading.append(node('h1','Modeller'));
  const tabs=node('div',null,'model-tabs');
  const panes=['Bu bilgisayar','4 haftalık örnek','Deney sonuçları'].map((title,i)=>{
    const button=node('button',title,'button quiet');
    button.type='button';
    button.setAttribute('aria-pressed',String(i===0));
    const pane=node('div',null,'model-pane');
    pane.hidden=i!==0;
    button.onclick=()=>panes.forEach((p,k)=>{
      p.hidden=k!==i;
      tabs.children[k].setAttribute('aria-pressed',String(k===i));
    });
    tabs.append(button);
    return pane;
  });
  heading.append(tabs);view.append(heading,...panes);root.append(view);
  panes.forEach(p=>p.append(node('p','Veriler getiriliyor…')));
  fetch('/model-results.json',{signal:ctx.signal,cache:'no-store'}).then(r=>r.json()).then(({groups,demo})=>{
    panes[1].replaceChildren();panes[2].replaceChildren();
    showDemo(panes[1],demo);showResults(panes[2],groups);
  }).catch(()=>{for(const p of panes.slice(1))p.textContent='Deney kayıtlarına ulaşılamadı.';});
  let busy=false;
  async function refresh(){
    if(busy || ctx.signal.aborted || document.hidden || panes[0].hidden) return;
    busy=true;
    const host=ctx.host?'?host='+encodeURIComponent(ctx.host):'';
    try{
      const [profile,cooling,outcomes,latest]=await Promise.all(['personal-profile','cooling-profile','outcomes','latest']
        .map(k=>ctx.api('telemetry/'+k+host)));
      if(!ctx.signal.aborted) renderLive(panes[0],profile,cooling,outcomes,latest?.dataStatus==='CURRENT');
    }catch{
      panes[0].textContent='Yerel model verilerine ulaşılamadı. Bağlantı yeniden denenecek.';
    }finally{busy=false;}
  }
  tabs.firstChild.addEventListener('click',refresh);
  refresh();
  const timer=setInterval(refresh,60000);
  return ()=>clearInterval(timer);
}
