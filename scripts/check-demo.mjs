import {askWithFallback} from '../backend/public/studio-assistant.js';
const base='http://127.0.0.1:3001/';
async function request(path,options={}) {
  const res=await fetch(base+path,{signal:AbortSignal.timeout(12000),...options});
  if(!res.ok) throw Error(path+' HTTP '+res.status);
  return res;
}
const ctx={
  signal:new AbortController().signal,
  async api(path,{body,signal}) {
    if(body.provider!=='rag-local') throw Error('Yerel mod seçilmedi');
    return (await request('api/'+path,{method:'POST',signal,
      headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})).json();
  }
};
async function check(){
  const latest=await (await request('api/telemetry/latest')).json();
  if(latest.dataStatus!=='CURRENT'||Math.abs(Date.now()-Date.parse(latest.timestampIso))>60000)
    throw Error('Son ölçüm güncel değil. Toplayıcıyı kontrol et.');
  console.log('Canlı ölçüm alınıyor.',new Date(latest.timestampIso).toLocaleString('tr-TR'));
  const ui=await (await request('studio-assistant.js')).text();
  if(!ui.includes('askWithFallback')) throw Error('Asistan arayüzü güncel değil.');
  const questions=[
    ['Genel durum','Bilgisayarımda bir sorun var mı?',/sağlık|CPU|uyarı/i],
    ['Bellek','Bellek (RAM) kullanımı hakkında kaydedilen uyarıları ve ölçümleri açıkla.',/RAM/i],
    ['Mavi ekran','Neden mavi ekran aldım?',/mavi ekran|döküm/i],
    ['Haftalık özet','Son 7 günü özetle.',/7 gün|hafta/i],
    ['Kişisel profil','Bilgisayarım kendi normaline göre nasıl?',/kişisel|güç|önceki|karşılaştır/i]
  ];
  for(const [label,question,expected] of questions){
    const r=await askWithFallback(ctx,{question,host:latest.host},true);
    if(r.provider!=='rag-local'||!expected.test(r.answer)) throw Error(label+' yanıtı doğrulanamadı.');
    console.log(label+' yanıtı alındı.');
  }
  console.log('Yerel asistan hazır.');
}
check().catch(e=>{console.error('Kontrol tamamlanamadı.',e.message);process.exitCode=1;});
