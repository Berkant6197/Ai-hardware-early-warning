const {test}=require('node:test');
const assert=require('node:assert/strict');
const {personalFusion}=require('../dist/analysis/personal-fusion');
const {pcForecast,incidentPatterns}=require('../dist/analysis/pc-forecast');
test('local error sequences require separate preceding episodes, not restarts or duplicate records',()=>{
  const list=[3,2,0].flatMap(day=>[
    {source:'Display',eventId:4101,occurredAtMs:end-day*DAY-30*MIN},
    {source:'nvlddmkm',eventId:14,occurredAtMs:end-day*DAY-20*MIN},
    {source:'BugCheck',eventId:1001,occurredAtMs:end-day*DAY+MIN},
  ].map(e=>({...e,host})));
  const r=incidentPatterns([...list,...list],host,end);
  assert.equal(r.crashes,2);
  assert.equal(r.repeated[0].followed,2);
  assert.equal(r.repeated[0].recent,true);
  assert.equal(incidentPatterns(list,host,end-DAY*2).repeated.length,0);
  assert.equal(incidentPatterns(list,'other',end).crashes,0);
});
test('PC forecasts use only closed hours on the same PC, without filling measurement gaps',()=>{
  const H=3600000;
  const rows=Array.from({length:110},(_,i)=>({
    host,deviceWindowKey:String(i),windowType:'1h',sampleCount:900,observedMinutes:55,
    windowEndIso:new Date(end-(109-i)*H).toISOString(),windowStartIso:new Date(end-(110-i)*H).toISOString(),
    cpuAvg:50,cpuTempAvg:55,cpuTempMax:66,gpuTempAvg:null,gpuTempMax:null,ramAvg:47,ramMax:60,
  }));
  const run=data=>pcForecast(data,host,end,[],base().devices).forecasts;
  const result=run(rows);
  assert.equal(result[0].peak,66);
  assert.equal(result[1].peak,66);
  assert.equal(result[2].peak,null);
  assert.equal(result[3].tests,0);
  assert.equal(result[6].peak,60);
  assert.deepEqual(run([...rows,{...rows.at(-1),host:'other',cpuTempMax:120},
    {...rows.at(-1),cpuTempMax:101,windowStartIso:new Date(end).toISOString(),
      windowEndIso:new Date(end+H).toISOString()}]),result);
  assert.equal(run(rows.slice(0,-1))[0].peak,null);
  assert.equal(run(rows.filter((_,i)=>i%2===0))[0].observedPairs,0);
});
const {thermalWeights}=require('../dist/analysis/thermal-weights');
const {thermalFeatures,thermalTransfer,scoreThermal}=require('../dist/analysis/thermal-transfer');
test('M100 model export matches sklearn for each sensor and combined model',()=>{
  for(const spec of Object.values(thermalWeights)){
    const [xs,scores]=spec.check;
    xs.forEach((x,i)=>assert.ok(Math.abs(scoreThermal(spec,x)-scores[i])<1e-8));
  }
});
test('personal baseline excludes recent hour and requires actual DIMM values',()=>{
  assert.deepEqual(thermalFeatures([...Array(48).fill(30),31,32,33,34]),[34,3,3,2.5,4,0]);
  const d=base();
  d.summaries=Array.from({length:780},(_,i)=>({
    host,windowType:'1m',sampleCount:8,deviceWindowKey:String(i),
    windowStartIso:new Date(end-(780-i)*MIN).toISOString(),
    windowEndIso:new Date(end-(779-i)*MIN).toISOString(),
    cpuTempAvg:55,gpuTempAvg:52,ramAvg:70,
  }));
  const check=()=>thermalTransfer(d.summaries,host,end).results;
  assert.equal(check()[3].key,'CPU_GPU');
  assert.notEqual(check()[3].status,'missing');
  d.summaries.forEach(s=>s.ramTempAvg=32);
  assert.equal(check()[3].status,'shadow');
  const old=check();
  d.summaries.push({...d.summaries.at(-1),host:'other',cpuTempAvg:120},
    {...d.summaries.at(-1),windowEndIso:new Date(end+MIN).toISOString(),cpuTempAvg:120});
  assert.deepEqual(check(),old);
  assert.equal(personalFusion(d).warning,false);
});
const {driveModel}=require('../dist/analysis/drive-inference');
const {minuteSeries,examples,componentModels}=require('../dist/analysis/component-model');
const DAY=86400000, MIN=60000, end=Date.UTC(2026,10,20,12),host='a';
function base(){
  return {end,host,devices:{CPU:'cpu',GPU:'gpu'},reports:[],events:[],summaries:[],windows:[]};
}
const event=(source,eventId)=>({host,source,eventId,occurredAtMs:end-100});
const report=(time,n,key='disk')=>({host,time,data:{disks:[{model:'test',key,source:'Windows Storage',mediaErrors:n}]}});
function window(part,days,minutes,temp,watts=80){
  return {host,endMs:end-days*DAY-minutes*MIN,points:[{part,device:part.toLowerCase(),
    temp,watts,load:70,rpm:null,control:null}]};
}
test('temperature rise at identical power plus a display event corroborates GPU only',()=>{
  const d=base();
  d.windows=[14,13,12,2,1,0].flatMap(day=>[0,5].map(m=>window('GPU',day,m,day>6?52:66)));
  assert.equal(personalFusion(d).warning,false);
  d.events=[event('Display',4101)];
  assert.deepEqual(personalFusion(d).findings.filter(f=>f.warning).map(f=>f.component),['GPU']);
  d.devices.GPU='different GPU';
  assert.equal(personalFusion(d).warning,false);
});
test('one power spike and unrelated shutdown cannot trigger CPU advice',()=>{
  const d=base();
  d.windows=[9,8,7,6,5].flatMap(day=>[0,5].map(m=>window('CPU',day,m,60)));
  d.windows.push(window('CPU',0,10,60,120));
  d.events=[event('Microsoft-Windows-WHEA-Logger',18)];
  assert.equal(personalFusion(d).warning,false);
  d.windows.push(window('CPU',0,5,60,120),window('CPU',0,0,60,120));
  assert.equal(personalFusion(d).findings.find(f=>f.component==='CPU').warning,true);
  d.events=[event('Microsoft-Windows-Kernel-Power',41)];
  assert.equal(personalFusion(d).warning,false);
});
test('memory pressure needs a matched observation and a Windows memory event',()=>{
  const d=base();
  d.summaries=Array.from({length:8},(_,i)=>({host,windowType:'1h',deviceWindowKey:'x',
    sampleCount:80,observedMinutes:40,underLoadSampleCount:5,ramAvg:i?40:68,cpuAvg:20,
    diskReadAvg:0,diskWriteAvg:0,windowStartIso:new Date(end-i*DAY-60*MIN).toISOString(),
    windowEndIso:new Date(end-i*DAY).toISOString()}));
  assert.equal(personalFusion(d).warning,false);
  d.events=[event('Microsoft-Windows-Resource-Exhaustion-Detector',2004)];
  assert.ok(personalFusion(d).findings.find(f=>f.component==='RAM').warning);
  d.summaries[2].host='other'; d.summaries[3].host='other';
  assert.equal(personalFusion(d).warning,false);
});
test('disk correlation rejects cross-drive, future, stale and other-host events',()=>{
  const d=base();
  d.reports=[report(end-15*MIN,0),report(end,1)];
  d.events=[event('stornvme',129)];
  assert.ok(personalFusion(d).warning);
  for(const extra of [{host:'other'},{occurredAtMs:end+1},{occurredAtMs:end-DAY}]){
    assert.equal(personalFusion({...d,events:[{...d.events[0],...extra}]}).warning,false);
  }
  d.reports[0]=report(end-15*MIN,0,'another');
  assert.equal(personalFusion(d).warning,false);
});
test('NVMe input coverage and SATA paths stay distinct',()=>{
  const drive={kind:'SSD',source:'NVMe SMART',spare:100,wear:5,critical:0,hours:500,
    temperature:39,unsafe:5,mediaErrors:0,cycles:200,unitsWritten:10000000,unitsRead:10000000,busy:50};
  assert.equal(driveModel(drive,[],end).type,'NVMe');
  assert.equal(driveModel({...drive,temperature:null},[],end),null);
  assert.equal(driveModel({...drive,critical:4},[],end),null);
  assert.equal(driveModel({kind:'SSD',model:'SATA',source:'SATA SMART',ata:{5:0,9:50}},[],end).type,'SATA');
});
test('models learn separate next-minute targets without bridging gaps or using future readings',()=>{
  const rows=Array.from({length:220},(_,i)=>({host,windowType:'1m',sampleCount:20,
    deviceWindowKey:'d',windowStartIso:new Date(end-(220-i)*MIN).toISOString(),
    windowEndIso:new Date(end-(219-i)*MIN).toISOString(),cpuAvg:50,cpuMax:60,errorCount:0,
    cpuTempAvg:i%2?55:50,ramAvg:i%2?60:65,ramMax:68,gpuLoadAvg:50,gpuPowerAvg:60,
    gpuVramAvg:40,gpuTempAvg:i%2?65:60,diskReadAvg:2,diskWriteAvg:1}));
  const trained=componentModels(rows,host,end);
  assert.ok(trained.every(m=>m.enabled && m.mae<m.baseline));
  assert.deepEqual(componentModels([...rows,{...rows[0],windowEndIso:new Date(end+MIN).toISOString()}],host,end),trained);
  rows.splice(100,1);
  assert.equal(examples(minuteSeries(rows,host,end),'CPU').length,215);
  assert.ok(componentModels(rows,'other',end).every(m=>!m.enabled));
});
