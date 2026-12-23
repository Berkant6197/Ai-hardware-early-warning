// Read a snapshot only. No serial numbers, raw payloads or host names in the output.
const fs=require('node:fs');
const req=require('node:module').createRequire(require('node:path').resolve(__dirname,'../backend/package.json'));
const {minuteSeries,examples,chooseModel,estimate}=req('./dist/analysis/component-model');
const {personalFusion}=req('./dist/analysis/personal-fusion');
const {observations,summarizeCooling,deviceKey}=req('./dist/analysis/cooling-profile');
const {driveModel}=req('./dist/analysis/drive-inference');
const MIN=60000;
async function replay(file,driveFile){
  const SQL=await req('sql.js')();
  const db=new SQL.Database(fs.readFileSync(file));
  function query(sql,args=[]){
    const s=db.prepare(sql);
    try{
      s.bind(args);
      const out=[];
      while(s.step()) out.push(s.getAsObject());
      return out;
    }finally{s.free()}
  }
  if(Object.values(query('pragma quick_check')[0])[0]!=='ok') throw Error('Incomplete database');
  const latest=query('select host,timestampMs,rawPayloadJson from telemetry_snapshots order by timestampMs desc limit 1')[0];
  const host=latest.host,end=Number(latest.timestampMs);
  const events=query('select host,occurredAtMs,occurredAtIso,eventId,source from hardware_error_events where host=?',[host]);
  const summaries=['1m','1h'].flatMap(type=>query('select * from telemetry_summaries where host=? and windowType=? and deviceWindowKey is not null and windowEndIso<=? order by windowEndIso desc limit ?',
    [host,type,new Date(end).toISOString(),type==='1m'?1440:800]));
  const windows=query('select host,endMs,points from cooling_windows where host=? and endMs<=?',[host,end])
    .map(w=>({...w,points:JSON.parse(w.points)}));
  const saved=new Set(windows.map(w=>Number(w.endMs)));
  const closed=Math.floor(end/(5*MIN))*5*MIN;
  for(let t=closed-1440*MIN;t<closed;t+=5*MIN){
    if(saved.has(t+5*MIN)) continue;
    const points=query('select rawPayloadJson,timestampMs from telemetry_snapshots where host=? and timestampMs>=? and timestampMs<?',
      [host,t,t+5*MIN]).flatMap(s=>observations(JSON.parse(s.rawPayloadJson),s.timestampMs,{cpuFanPct:null,cpuFanRpm:null}));
    windows.push({host,endMs:t+5*MIN,points:summarizeCooling(points,t+5*MIN)});
  }
  db.close();
  const raw=JSON.parse(latest.rawPayloadJson);
  const minutes=minuteSeries(summaries,host,end);
  const result={start:minutes[0]?.windowStartIso,end:new Date(end),samples:minutes.reduce((a,s)=>a+s.sampleCount,0),
    minutes:minutes.length,windows:windows.flatMap(w=>w.points).reduce((a,p)=>({...a,[p.part]:(a[p.part]||0)+1}),{}),models:{}};
  const split=Date.parse(minutes[Math.floor(minutes.length*.8)].windowStartIso);
  result.split=new Date(split);
  for(const part of ['CPU','RAM','GPU']){
    const rows=examples(minutes,part);
    const training=rows.filter(r=>r.end<=split);
    const test=rows.filter(r=>r.end>split);
    const fit=chooseModel(training);
    if(!fit || !test.length){result.models[part]={status:'learning'};continue;}
    const average=fn=>test.reduce((s,r)=>s+Math.abs(fn(r)),0)/test.length;
    const baseline=average(r=>r.y);
    const mae=average(r=>estimate(fit.model,r.x)-r.y);
    result.models[part]={training:training.length,test:test.length,validation:fit.mae,
      validationBaseline:fit.naive,enabled:fit.enabled,mae,baseline,selected:fit.enabled?mae:baseline};
  }
  const reports=[];
  if(driveFile){
    const disks=JSON.parse(fs.readFileSync(driveFile,'utf8')),time=Math.trunc(fs.statSync(driveFile).mtimeMs);
    if(time<=end && time>end-30*MIN) {
      reports.push({host,time,data:{disks}});
      result.disks=disks.map(d=>driveModel(d,[],time));
    }
  }
  const review=personalFusion({host,end,events,summaries,windows,reports,
    devices:{CPU:deviceKey(raw,'CPU'),GPU:deviceKey(raw,'GPU')}});
  result.context=review.context;
  result.thermal=review.thermal;
  result.local=review.local;
  result.warning=review.warning;
  result.review=review.findings.map(({component,warning})=>({component,warning}));
  result.liveModels=review.models;
  console.log(JSON.stringify(result,null,2));
}
replay(process.argv[2],process.argv[3]).catch(e=>{console.error(e);process.exitCode=1;});
