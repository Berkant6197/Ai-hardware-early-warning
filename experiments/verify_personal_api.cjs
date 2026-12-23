// Exercise migrations and the real HTTP route only on a disposable SQLite copy.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const assert=require('node:assert/strict');
const req=require('node:module').createRequire(path.resolve(__dirname,'../backend/package.json'));
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'tez-thermal-'));
process.env.DB_TYPE='sqlite';
process.env.SQLITE_PATH=path.join(folder,'trial.sqlite');
fs.copyFileSync(process.argv[2],process.env.SQLITE_PATH);
const {NestFactory}=req('@nestjs/core');
const {AppModule}=req('./dist/app.module');
async function verify(){
 const app=await NestFactory.create(AppModule,{logger:false,abortOnError:false});
 try {
   await app.listen(0,'127.0.0.1');
   const res=await fetch((await app.getUrl())+'/api/telemetry/personal-profile');
   assert.equal(res.status,200);
   const profile=await res.json();
   const results=profile.fusion.thermal.results;
   assert.equal(results.length,4);
   assert.equal(profile.fusion.local.forecasts.length,9);
   const chat=await fetch((await app.getUrl())+'/api/assistant/chat',{
     method:'POST',headers:{'Content-Type':'application/json'},
     body:JSON.stringify({provider:'rag-local',question:'Ekran kartım son 4 haftada aynı güçte daha mı sıcak çalışıyor?'})
   });
   assert.equal(chat.status,201);
   const reply=await chat.json();
   assert.match(reply.answer,/Ekran kartı|Karşılaştırma/);
   console.log(reply.answer.slice(0,600));
   for(const question of [
     'Ekran kartım oyunlarda çok ısınıyor, sebebi ne olabilir?',
     'XMP açınca mavi ekran alıyorum',
     'İşlemci sıcaklığı ölçme programı önerir misin?',
     'Bilgisayar SSD’yi görmüyor, ne yapmalıyım?',
     'Ses var ama ekran gidiyor',
     'İşlemcim oyunlarda 95 derece oluyor',
     'Bellek (RAM) kullanımı hakkında kaydedilen uyarıları ve ölçümleri açıkla.',
     'Bilgisayarımda yakın zamanda arıza çıkacağını gösteren bir belirti var mı?'
   ]){
     const response=await fetch((await app.getUrl())+'/api/assistant/chat',{
       method:'POST',headers:{'Content-Type':'application/json'},
       body:JSON.stringify({provider:'rag-local',question})
     });
     assert.equal(response.status,201);
     const result=await response.json();
     console.log(question,result.latencyMs,result.caseSources.map(c=>c.id),result.answer);
     if(question.includes('programı')) assert.match(result.answer,/Libre Hardware Monitor/);
     else assert.match(result.answer,/Windows kayıtları/);
   }
   const db=app.get(req('typeorm').DataSource);
   assert.equal((await db.query('pragma quick_check'))[0].quick_check,'ok');
   console.log(results,await db.query('select count(*) n, count(ramTempC) ram from telemetry_snapshots'));
 } finally {
   await app.close();
   fs.unlinkSync(process.env.SQLITE_PATH);
   fs.rmdirSync(folder);
 }
}
verify().catch(e=>{console.error(e.message);process.exitCode=1});
