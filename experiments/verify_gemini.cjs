// Opt-in Gemini smoke test. Uses a disposable snapshot and tests auto fallback on the same host.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const req=require('node:module').createRequire(path.resolve(__dirname,'../backend/package.json'));
req('dotenv').config({path:path.resolve(__dirname,'../backend/.env'),quiet:true});
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'assistant-'));
process.env.SQLITE_PATH=path.join(folder,'copy.sqlite');
process.env.DB_TYPE='sqlite';
const questions=['Bilgisayar SSD’yi görmüyor, ne yapmalıyım?','Ekran kartım oyunlarda çok ısınıyor, sebebi ne olabilir?','XMP açınca mavi ekran alıyorum'];
async function main(){
 let app;
 const request=global.fetch;
 const live=process.argv.includes('--online');
 let offline=true, calls=0;
 try {
  fs.copyFileSync(path.resolve(__dirname,'../backend/data/live-test/telemetry.sqlite'),process.env.SQLITE_PATH);
  app=await req('@nestjs/core').NestFactory.create(req('./dist/app.module').AppModule,{logger:false,abortOnError:false});
  await app.listen(0,'127.0.0.1');
  const base=await app.getUrl();
  const {host}=await (await request(base+'/api/telemetry/latest')).json();
  const ask=async(question,provider)=>{
    const response=await request(base+'/api/assistant/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({question,host,provider})});
    assert.equal(response.status,201);
    return response.json();
  };
  global.fetch=async(url,options)=>{
    if(!String(url).startsWith('https://generativelanguage.googleapis.com/'))throw Error('unexpected destination');
    calls++;
    if(offline) throw new TypeError('offline');
    const payload=JSON.parse(options.body);
    const content=payload.contents[0].parts[0].text;
    if(content.includes(host)||/\.exe|\.dmp|rawPayload|[a-z]:\\|timestampIso|KINGSTON/i.test(content)) throw Error('sensitive input');
    const result=await request(url,options);
    console.log('Gemini HTTP',result.status);
    if(result.ok){
      const raw=(await result.clone().json()).candidates?.[0]?.content?.parts?.filter(p=>!p.thought).map(p=>p.text??'').join('')??'';
      try {req('./dist/ai-assistant/gemini-answer').checkedAnswer(raw,content)}
      catch(e){console.log('Rejected',e.name==='SyntaxError'?'JSON':e.message)}
    }
    return result;
  };
  const local=await ask(questions[0],'rag-local');
  assert.equal(calls,0);
  assert.equal(local.provider,'rag-local');
  for(const question of questions){
    const answer=await ask(question);
    assert.equal(answer.provider,'rag-local');
    assert.match(answer.answer,/Windows kayıtları/);
    assert.ok(answer.caseSources.length);
  }
  assert.equal(calls,3);
  console.log('offline fallback 3/3, local-only network calls 0');
  if(live){
    offline=false;
    for(const question of process.argv.includes('--disk')?questions.slice(0,1):questions){
      const answer=await ask(question);
      console.log(question,answer.provider,answer.model,answer.latencyMs,answer.caseSources.map(s=>s.id),answer.answer.slice(0,980));
      if(answer.provider!=='gemini')process.exitCode=1;
    }
  }
 } finally {
   global.fetch=request;
   if(app)await app.close();
   if(fs.existsSync(process.env.SQLITE_PATH))fs.unlinkSync(process.env.SQLITE_PATH);
   fs.rmdirSync(folder);
 }
}
main().catch(e=>{console.error(e.name,e.code||'test failed');process.exitCode=1});
