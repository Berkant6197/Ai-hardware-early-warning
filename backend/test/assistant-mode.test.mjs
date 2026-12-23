import {test} from 'node:test';
import assert from 'node:assert/strict';
import {askWithFallback} from '../public/studio-assistant.js';

const body={question:'Son RAM uyarısı',host:'pc',alertId:13};

test('local chat never tries an external provider or retries a local failure',async()=>{
  const requests=[];
  const ctx={signal:new AbortController().signal,api:async(path,options)=>{
    requests.push(options.body);
    throw Error('unavailable');
  }};
  await assert.rejects(askWithFallback(ctx,body,true),/unavailable/);
  assert.deepEqual(requests,[{...body,provider:'rag-local'}]);
});

test('automatic mode preserves the question and alert when falling back',async()=>{
  const requests=[];
  const ctx={signal:new AbortController().signal,api:async(path,options)=>{
    requests.push(options.body);
    if(requests.length===1) throw Error('timeout');
    return {answer:'RAM'};
  }};
  assert.equal((await askWithFallback(ctx,body,false)).answer,'RAM');
  assert.deepEqual(requests,[body,{...body,provider:'rag-local'}]);
});

test('leaving the chat prevents a retry',async()=>{
  const c=new AbortController();
  let calls=0;
  await assert.rejects(askWithFallback({signal:c.signal,api:async()=>{
    calls++;
    c.abort();
    throw Error('closed');
  }},body,false),/closed/);
  assert.equal(calls,1);
});
