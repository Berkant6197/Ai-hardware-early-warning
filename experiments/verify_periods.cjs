// Run against an isolated database copy. --online sends scoped summaries for two questions to Gemini.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const req=require('node:module').createRequire(path.resolve(__dirname,'../backend/package.json'));
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'period-'));
process.env.DB_TYPE='sqlite';
process.env.SQLITE_PATH=path.join(tmp,'trial.sqlite');
if(process.argv.includes('--online'))req('dotenv').config({path:path.resolve(__dirname,'../backend/.env'),quiet:true});
const {parseHistoryPeriod}=req('./dist/analysis/history-period');
const {AppModule}=req('./dist/app.module');
const {TelemetryService}=req('./dist/telemetry/telemetry.service');
async function main(){
 let app;
 try{
  fs.copyFileSync(path.resolve(__dirname,'../backend/data/live-test/telemetry.sqlite'),process.env.SQLITE_PATH);
  app=await req('@nestjs/core').NestFactory.create(AppModule,{logger:false,abortOnError:false});
  await app.listen(0,'127.0.0.1');
  for(const job of app.get(req('@nestjs/schedule').SchedulerRegistry).getCronJobs().values())job.stop();
  const base=await app.getUrl();
  const {host}=await (await fetch(base+'/api/telemetry/latest')).json();
  const db=app.get(req('typeorm').DataSource);
  assert.equal((await db.query('pragma quick_check'))[0].quick_check,'ok');
  const questions=['Bir aydır ekran kartım ne halde?','Son iki ayda RAM kullanımım nasıl değişti?','Son 3 gündür işlemci sıcaklığım nasıl?','Geçen aya göre ekran kartım daha sıcak mı?','18.12.2026 ile 21.12.2026 arasında ekran kartım kaç dereceydi?','Son bir yılda ekran kartım nasıl?'];
  for(const question of process.argv.includes('--online')?questions.slice(0,2):questions){
   const result=await (await fetch(base+'/api/assistant/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({host,question,provider:process.argv.includes('--online')?'gemini':'rag-local'})})).json();
   console.log(question,result.provider,result.latencyMs,result.answer);
   assert.ok(result.answer);
  }
  const service=app.get(TelemetryService);
  let target=host;
  if(process.argv.includes('--year')){
    target='synthetic';
    const conn=db.driver.databaseConnection;
    const size=()=>conn.exec("select (p.page_count-f.freelist_count)*s.page_size from pragma_page_count p,pragma_freelist_count f,pragma_page_size s")[0].values[0][0];
    const initial=size();
    const h=3600000,end=Math.floor(Date.now()/h)*h;
    const model=(await db.query("select * from telemetry_summaries where windowType='1h' and gpuTempMax is not null limit 1"))[0];
    delete model.id;
    const stmt=conn.prepare('INSERT INTO telemetry_summaries ('+Object.keys(model).map(k=>'"'+k+'"').join(',')+') VALUES ('+Object.keys(model).map(()=>'?').join(',')+')');
    conn.run('BEGIN');
    for(const [windowType,duration] of [['1h',h],['1d',h*24]]){
      for(let i=0;i<365*24*h/duration;i++){
        const finish=Math.floor(end/duration)*duration-i*duration;
        const windowEndIso=new Date(finish).toISOString();
        stmt.run(Object.values({...model,host:target,windowType,windowEndIso,windowStartIso:new Date(finish-duration).toISOString(),deviceWindowKey:JSON.stringify([target,windowType,windowEndIso])}));
      }
    }
    stmt.free();
    conn.run('COMMIT');
    console.log('Synthetic archive 9125 rows incl indexes, additional used MiB:',((size()-initial)/1048576).toFixed(2));
  }
  for(const q of ['son 30 gun','son iki ay','son 1 yil']){
    const times=[];
    for(let i=0;i<6;i++){
      const start=performance.now();
      const text=await service.describePeriod(target,parseHistoryPeriod(q),['GPU'],q);
      if(target!==host)assert.match(text,/Ekran kartı sıcaklığı ortalaması/);
      times.push(Math.round(performance.now()-start));
    }
    console.log(q,times);
  }
 }finally{
  if(app)await app.close();
  if(fs.existsSync(process.env.SQLITE_PATH))fs.unlinkSync(process.env.SQLITE_PATH);
  fs.rmdirSync(tmp);
 }
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
